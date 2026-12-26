import type {
  CandidateTask,
  InboundMessage,
} from '../entities/inboundMessage/InboundMessage';
import type { InboundIngestProjectConfig } from '../entities/inboundMessage/InboundIngestConfig';
import type { InboundIssueStatusRepository } from './adapter-interfaces/InboundIssueStatusRepository';
import type { InboundProcessedStateRepository } from './adapter-interfaces/InboundProcessedStateRepository';
import type { InboundTaskRepository } from './adapter-interfaces/InboundTaskRepository';
import type { InboundTriageRepository } from './adapter-interfaces/InboundTriageRepository';
import { inboundWakePendingOf } from '../services/inboundMessage/inboundRecordsOf';
import { inboundTaskCommentBodyOf } from '../services/inboundMessage/inboundTaskComment';
import {
  ProcessInboundMessagesUseCase,
  type InboundMessageOutcome,
  type ProcessInboundMessagesDependencies,
} from './ProcessInboundMessagesUseCase';

const project: InboundIngestProjectConfig = {
  projectCode: 'example',
  taskRepository: 'example-owner/example-tasks',
  projectUrl: 'https://github.com/users/example-owner/projects/7',
  criteriaFilePath: '/unused',
  skipLabelIds: [],
  newTaskLabelNames: ['inbound-message'],
  newTaskLabelRules: [],
  maxNewTasksPer10Minutes: 5,
};

const ownerHeldTask: CandidateTask = {
  issueUrl: 'https://github.com/o/r/issues/1',
  title: 'owner held',
};
const otherTask: CandidateTask = {
  issueUrl: 'https://github.com/o/r/issues/2',
  title: 'other',
};

const message = (
  messageId: string,
  conversationId: string,
  sentAtIso: string,
): InboundMessage => ({
  messageId,
  channel: 'gmail',
  conversationId,
  senderAddress: 'sender@example.com',
  senderDisplayName: null,
  sentAtIso,
  subject: `SMS 090-1234-5678 ${messageId}`,
  body: `body ${messageId}`,
  labelIds: [],
  isSentByMailbox: false,
});

const buildUseCase = (input: {
  messages: InboundMessage[];
  searchReturnsCreatedTasks: boolean;
}) => {
  const processed = new Set<string>();
  const created: CandidateTask[] = [];
  const comment = jest.fn(async (_url: string, _body: string) => undefined);
  const createTask = jest.fn(async (task: { body: string }) => {
    const createdTask: CandidateTask = {
      issueUrl: `https://github.com/o/r/issues/${100 + created.length}`,
      title: 'created',
      summary: task.body,
    };
    created.push(createdTask);
    return { issueUrl: createdTask.issueUrl, title: createdTask.title };
  });
  const search = jest.fn(
    async (
      _repo: { taskRepository: string; projectUrl: string },
      text: string,
    ) => {
      if (text.includes('inbound-owner-reply-thread'))
        return input.searchReturnsCreatedTasks
          ? created.filter((task) => (task.summary ?? '').includes(text))
          : [];
      return text === '09012345678' ? [otherTask, ownerHeldTask] : [];
    },
  );
  const taskRepository: InboundTaskRepository = {
    searchOpenTasksMentioning: search,
    searchOpenTasksRecordingConversation: jest.fn(async () => []),
    findTaskByExactTitleUpdatedSince: jest.fn(async () => null),
    commentOnTask: comment,
    createTask,
  };
  const triageRepository: InboundTriageRepository = {
    runTriage: jest.fn(async () => ({
      rawText: JSON.stringify({
        judgements: input.messages.map((each) => ({
          messageId: each.messageId,
          category: 'action',
          candidateIssueUrl: ownerHeldTask.issueUrl,
        })),
      }),
      inputTokens: 1,
      outputTokens: 1,
    })),
  };
  const processedStateRepository: InboundProcessedStateRepository = {
    isProcessed: async (key) => processed.has(key),
    markProcessed: async (keys) => {
      keys.forEach((key) => processed.add(key));
    },
  };
  const issueStatusRepository: InboundIssueStatusRepository = {
    readIssueStatus: jest.fn(async () => ({
      status: 'Todo by human',
      isClosed: false,
    })),
    updateIssueStatus: jest.fn(async () => undefined),
  };
  const dependencies: ProcessInboundMessagesDependencies = {
    triageRepository,
    taskRepository,
    processedStateRepository,
    threadIdOfRfcMessageId: jest.fn(async () => null),
    issueStatusRepository,
    ownerReplyTask: {
      bodyNote: 'Owner reply task body note for tests.',
    },
  };
  return {
    useCase: new ProcessInboundMessagesUseCase(dependencies),
    processed,
    created,
    comment,
    createTask,
  };
};

type RoutedOutcome = Extract<
  InboundMessageOutcome,
  { outcome: 'ownerReplyTaskRouted' }
>;

const isRouted = (outcome: InboundMessageOutcome): outcome is RoutedOutcome =>
  outcome.outcome === 'ownerReplyTaskRouted';

describe('ProcessInboundMessagesUseCase owner reply task for messages of one thread in one run', () => {
  const cases: {
    name: string;
    messages: InboundMessage[];
    searchReturnsCreatedTasks: boolean;
    expectedThreadOfMessage: Record<string, string>;
  }[] = [
    {
      name: 'creates one owner reply task for two messages of the same thread while the search does not return the created task yet',
      messages: [
        message('m1', 'thread-shared', '2026-12-18T01:02:03Z'),
        message('m2', 'thread-shared', '2026-12-18T01:05:00Z'),
      ],
      searchReturnsCreatedTasks: false,
      expectedThreadOfMessage: {
        'gmail:m1': 'thread-shared',
        'gmail:m2': 'thread-shared',
      },
    },
    {
      name: 'creates one owner reply task for three messages of the same thread while the search does not return the created task yet',
      messages: [
        message('m1', 'thread-shared', '2026-12-18T01:02:03Z'),
        message('m2', 'thread-shared', '2026-12-18T01:05:00Z'),
        message('m3', 'thread-shared', '2026-12-18T01:07:00Z'),
      ],
      searchReturnsCreatedTasks: false,
      expectedThreadOfMessage: {
        'gmail:m1': 'thread-shared',
        'gmail:m2': 'thread-shared',
        'gmail:m3': 'thread-shared',
      },
    },
    {
      name: 'creates one owner reply task per thread when two threads each have two messages and the search lags',
      messages: [
        message('m1', 'thread-a', '2026-12-18T01:02:03Z'),
        message('m2', 'thread-b', '2026-12-18T01:03:00Z'),
        message('m3', 'thread-a', '2026-12-18T01:05:00Z'),
        message('m4', 'thread-b', '2026-12-18T01:06:00Z'),
      ],
      searchReturnsCreatedTasks: false,
      expectedThreadOfMessage: {
        'gmail:m1': 'thread-a',
        'gmail:m2': 'thread-b',
        'gmail:m3': 'thread-a',
        'gmail:m4': 'thread-b',
      },
    },
    {
      name: 'creates one owner reply task for two messages of the same thread when the search returns the created task',
      messages: [
        message('m1', 'thread-shared', '2026-12-18T01:02:03Z'),
        message('m2', 'thread-shared', '2026-12-18T01:05:00Z'),
      ],
      searchReturnsCreatedTasks: true,
      expectedThreadOfMessage: {
        'gmail:m1': 'thread-shared',
        'gmail:m2': 'thread-shared',
      },
    },
    {
      name: 'creates separate owner reply tasks for messages of different threads',
      messages: [
        message('m1', 'thread-a', '2026-12-18T01:02:03Z'),
        message('m2', 'thread-b', '2026-12-18T01:05:00Z'),
      ],
      searchReturnsCreatedTasks: false,
      expectedThreadOfMessage: {
        'gmail:m1': 'thread-a',
        'gmail:m2': 'thread-b',
      },
    },
  ];
  it.each(cases)(
    '$name',
    async ({
      messages,
      searchReturnsCreatedTasks,
      expectedThreadOfMessage,
    }) => {
      const built = buildUseCase({ messages, searchReturnsCreatedTasks });
      const result = await built.useCase.execute({
        project,
        triageModel: 'claude-haiku-5-5',
        criteriaText: 'criteria',
        messages,
        reserveNewTask: () => true,
      });
      const threadCount = new Set(Object.values(expectedThreadOfMessage)).size;
      expect(built.createTask).toHaveBeenCalledTimes(threadCount);
      const routed = result.outcomes.filter(isRouted);
      expect(routed.map((outcome) => outcome.messageKey).sort()).toEqual(
        Object.keys(expectedThreadOfMessage).sort(),
      );
      expect(routed.every((o) => o.issueUrl === ownerHeldTask.issueUrl)).toBe(
        true,
      );
      expect(routed.filter((o) => o.createdOwnerReplyTask)).toHaveLength(
        threadCount,
      );
      const replyUrlOfThread = new Map<string, string>();
      for (const outcome of routed) {
        const thread = expectedThreadOfMessage[outcome.messageKey];
        const known = replyUrlOfThread.get(thread);
        if (known === undefined)
          replyUrlOfThread.set(thread, outcome.ownerReplyIssueUrl);
        else expect(outcome.ownerReplyIssueUrl).toBe(known);
      }
      expect(new Set(replyUrlOfThread.values()).size).toBe(threadCount);
      expect([...replyUrlOfThread.values()].sort()).toEqual(
        built.created.map((task) => task.issueUrl).sort(),
      );
      const createdUrls = new Set(built.created.map((task) => task.issueUrl));
      const replyComments = built.comment.mock.calls.filter(([url]) =>
        createdUrls.has(url),
      );
      expect(replyComments).toHaveLength(messages.length);
      for (const each of messages) {
        const thread = expectedThreadOfMessage[`gmail:${each.messageId}`];
        expect(built.comment).toHaveBeenCalledWith(
          replyUrlOfThread.get(thread),
          inboundTaskCommentBodyOf(each),
        );
      }
      for (const each of messages)
        expect(built.processed.has(`gmail:${each.messageId}`)).toBe(true);
    },
  );

  it('queues no wake when a later message of the same run reuses the owner reply task the run created', async () => {
    const messages = [
      message('m1', 'thread-a', '2026-12-18T01:00:00Z'),
      message('m2', 'thread-a', '2026-12-18T01:01:00Z'),
    ];
    const built = buildUseCase({ messages, searchReturnsCreatedTasks: false });
    const result = await built.useCase.execute({
      project,
      triageModel: 'claude-haiku-5-5',
      criteriaText: 'criteria',
      messages,
      reserveNewTask: () => true,
    });
    expect(
      inboundWakePendingOf({
        outcomes: result.outcomes,
        messages,
        recordedAtIso: '2026-12-18T01:02:00Z',
      }),
    ).toEqual([]);
  });
});
