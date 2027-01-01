import type {
  CandidateTask,
  InboundMessage,
} from '../entities/inboundMessage/InboundMessage';
import type { InboundIngestProjectConfig } from '../entities/inboundMessage/InboundIngestConfig';
import type { InboundProcessedStateRepository } from './adapter-interfaces/InboundProcessedStateRepository';
import type { InboundTaskRepository } from './adapter-interfaces/InboundTaskRepository';
import type { InboundTriageRepository } from './adapter-interfaces/InboundTriageRepository';

import { ProcessInboundMessagesUseCase } from './ProcessInboundMessagesUseCase';
import { withDistinctiveNameExtraction } from './inboundTriageTestHelper';

const project: InboundIngestProjectConfig = {
  projectCode: 'example',
  taskRepository: 'example-owner/example-repo',
  projectUrl: 'https://github.com/users/example-owner/projects/7',
  criteriaFilePath: '/unused',
  skipLabelIds: [],
  newTaskLabelNames: ['inbound-message'],
  newTaskLabelRules: [],
  maxNewTasksPer10Minutes: 5,
};

const chatMessage = (
  messageId: string,
  overrides: Partial<InboundMessage> = {},
): InboundMessage => ({
  messageId,
  channel: 'chat',
  conversationId: 'spaces/AAA/threads/T1',
  senderAddress: 'users/111',
  sentAtIso: '2026-12-21T00:00:00Z',
  subject: 'subject',
  body: 'body',
  labelIds: [],
  isSentByMailbox: false,
  senderDisplayName: 'Taro Sample',
  ...overrides,
});

const task: CandidateTask = {
  issueUrl: 'https://github.com/example-owner/example-repo/issues/1',
  title: 'Existing task',
};

type Fakes = {
  triage: jest.MockedFunction<InboundTriageRepository['runTriage']>;
  search: jest.Mock;
  recordingSearch: jest.Mock;
  taskRecordsConversation: jest.Mock;
  filterTasksRecordingConversation?: jest.Mock;
  commentOnTask: jest.Mock;
  createTask: jest.Mock;
  processed: Set<string>;
  markProcessed: jest.Mock;
};

const fakesWith = (overrides: Partial<Fakes> = {}): Fakes => {
  const processed = new Set<string>();
  return {
    triage: jest.fn<
      ReturnType<InboundTriageRepository['runTriage']>,
      Parameters<InboundTriageRepository['runTriage']>
    >(async ({ prompt }) => ({
      rawText: JSON.stringify({
        judgements: [
          {
            messageId: 'm1',
            category: 'action',
            candidateIssueUrl: prompt.includes(task.issueUrl)
              ? task.issueUrl
              : 'new',
          },
        ],
      }),
      inputTokens: 1,
      outputTokens: 1,
    })),
    search: jest.fn(async () => []),
    recordingSearch: jest.fn(async () => []),
    taskRecordsConversation: jest.fn(async () => false),
    commentOnTask: jest.fn(async () => undefined),
    createTask: jest.fn(async () => ({
      issueUrl: 'https://github.com/example-owner/example-repo/issues/2',
      title: 'Created task',
    })),
    processed,
    markProcessed: jest.fn(async (keys: string[]) => {
      keys.forEach((key) => processed.add(key));
    }),
    ...overrides,
  };
};

const useCaseWith = (fakes: Fakes) => {
  const taskRepository: InboundTaskRepository = {
    searchOpenTasksMentioning: fakes.search,
    searchOpenTasksRecordingConversation: fakes.recordingSearch,
    taskRecordsConversation: fakes.taskRecordsConversation,
    ...(fakes.filterTasksRecordingConversation === undefined
      ? {}
      : {
          filterTasksRecordingConversation:
            fakes.filterTasksRecordingConversation,
        }),
    commentOnTask: fakes.commentOnTask,
    createTask: fakes.createTask,
    findTaskByExactTitleUpdatedSince: jest.fn(async () => null),
  };
  const triageRepository: InboundTriageRepository = {
    runTriage: withDistinctiveNameExtraction(fakes.triage),
  };
  const processedStateRepository: InboundProcessedStateRepository = {
    isProcessed: async (key) => fakes.processed.has(key),
    markProcessed: fakes.markProcessed,
  };
  return new ProcessInboundMessagesUseCase({
    taskRepository,
    triageRepository,
    processedStateRepository,
    threadIdOfRfcMessageId: jest.fn(async () => null),
  });
};

const run = (fakes: Fakes, inboundMessage: InboundMessage) =>
  useCaseWith(fakes).execute({
    project,
    triageModel: 'claude-haiku-5-5',
    criteriaText: 'criteria',
    messages: [inboundMessage],
    reserveNewTask: () => true,
  });

describe('ProcessInboundMessagesUseCase chat conversation candidates', () => {
  it('passes every conversation candidate to the batch filter and keeps its result', async () => {
    const recordedTask: CandidateTask = {
      issueUrl: 'https://github.com/example-owner/example-repo/issues/10',
      title: 'Already recorded task',
      body: 'Conversation id: spaces/AAA',
    };
    const unrecordedTask: CandidateTask = {
      issueUrl: 'https://github.com/example-owner/example-repo/issues/11',
      title: 'Unrecorded task',
    };
    const filterTasksRecordingConversation = jest.fn(
      async (candidates: CandidateTask[]) => [candidates[0]],
    );
    const fakes = fakesWith({
      search: jest.fn(async () => [recordedTask, unrecordedTask]),
      taskRecordsConversation: jest.fn(async () => {
        throw new Error('single-item lookup must not be used');
      }),
      filterTasksRecordingConversation,
    });

    await run(fakes, chatMessage('m1'));

    expect(filterTasksRecordingConversation).toHaveBeenCalledTimes(1);
    expect(filterTasksRecordingConversation).toHaveBeenCalledWith(
      [recordedTask, unrecordedTask],
      'spaces/AAA',
    );
    expect(fakes.taskRecordsConversation).not.toHaveBeenCalled();
    const prompt = fakes.triage.mock.calls[0]?.[0].prompt ?? '';
    expect(prompt).toContain(recordedTask.issueUrl);
    expect(prompt).not.toContain(unrecordedTask.issueUrl);
  });

  it('uses the conversation batch filter for Gmail chat-space recording tasks', async () => {
    const recordedTask: CandidateTask = {
      issueUrl: 'https://github.com/example-owner/example-repo/issues/12',
      title: 'Already recorded task',
      body: 'Conversation id: spaces/AAA',
    };
    const unrecordedTask: CandidateTask = {
      issueUrl: 'https://github.com/example-owner/example-repo/issues/13',
      title: 'Unrecorded task',
    };
    const filterTasksRecordingConversation = jest.fn(
      async (candidates: CandidateTask[]) => [candidates[0]],
    );
    const fakes = fakesWith({
      search: jest.fn(async () => [recordedTask, unrecordedTask]),
      taskRecordsConversation: jest.fn(async () => {
        throw new Error('single-item lookup must not be used');
      }),
      filterTasksRecordingConversation,
    });

    await run(
      fakes,
      chatMessage('m1', {
        channel: 'gmail',
        chatSpaceName: 'spaces/AAA',
      }),
    );

    expect(filterTasksRecordingConversation).toHaveBeenCalledTimes(1);
    expect(filterTasksRecordingConversation).toHaveBeenCalledWith(
      [unrecordedTask],
      'spaces/AAA',
    );
    expect(fakes.taskRecordsConversation).not.toHaveBeenCalled();
  });

  it('keeps a display-name match from the same conversation as a candidate', async () => {
    const fakes = fakesWith({
      search: jest.fn(async () => [task]),
      taskRecordsConversation: jest.fn(async () => true),
    });

    await run(fakes, chatMessage('m1'));

    expect(fakes.taskRecordsConversation).toHaveBeenCalledWith(
      task,
      'spaces/AAA',
    );
    expect(fakes.commentOnTask).toHaveBeenCalledWith(
      task.issueUrl,
      expect.any(String),
    );
    expect(fakes.createTask).not.toHaveBeenCalled();
  });

  it('creates a new task when a display-name match is from another conversation', async () => {
    const fakes = fakesWith({
      search: jest.fn(async () => [task]),
      taskRecordsConversation: jest.fn(async () => false),
    });

    await run(fakes, chatMessage('m1'));

    expect(fakes.taskRecordsConversation).toHaveBeenCalledWith(
      task,
      'spaces/AAA',
    );
    expect(fakes.createTask).toHaveBeenCalledTimes(1);
    expect(fakes.commentOnTask).not.toHaveBeenCalledWith(
      task.issueUrl,
      expect.any(String),
    );
  });

  it('keeps a display-name match from another thread in the same space as a candidate', async () => {
    const fakes = fakesWith({
      search: jest.fn(async () => [task]),
      taskRecordsConversation: jest.fn(
        async (_candidate: CandidateTask, conversationKey: string) =>
          conversationKey === 'spaces/AAA',
      ),
    });

    await run(
      fakes,
      chatMessage('m1', { conversationId: 'spaces/AAA/threads/T2' }),
    );

    expect(fakes.taskRecordsConversation).toHaveBeenCalledWith(
      task,
      'spaces/AAA',
    );
    expect(fakes.commentOnTask).toHaveBeenCalledWith(
      task.issueUrl,
      expect.any(String),
    );
    expect(fakes.createTask).not.toHaveBeenCalled();
  });

  it('creates a new task when the display-name match is from another space', async () => {
    const fakes = fakesWith({
      search: jest.fn(async () => [task]),
      taskRecordsConversation: jest.fn(
        async (_candidate: CandidateTask, conversationKey: string) =>
          conversationKey === 'spaces/AAA',
      ),
    });

    await run(
      fakes,
      chatMessage('m1', { conversationId: 'spaces/BBB/threads/T9' }),
    );

    expect(fakes.taskRecordsConversation).toHaveBeenCalledWith(
      task,
      'spaces/BBB',
    );
    expect(fakes.createTask).toHaveBeenCalledTimes(1);
    expect(fakes.commentOnTask).not.toHaveBeenCalledWith(
      task.issueUrl,
      expect.any(String),
    );
  });

  it('keeps a tracker-key match from another conversation as a candidate', async () => {
    const fakes = fakesWith({
      search: jest.fn(
        async (
          _repository: { taskRepository: string; projectUrl: string },
          searchText: string,
        ) =>
          searchText === 'ABC-1'
            ? [{ ...task, title: 'ABC-1 Existing task' }]
            : [],
      ),
      taskRecordsConversation: jest.fn(async () => false),
    });

    await run(fakes, chatMessage('m1', { subject: '[ABC-1] status update' }));

    expect(fakes.taskRecordsConversation).not.toHaveBeenCalled();
    expect(fakes.commentOnTask).toHaveBeenCalledWith(
      task.issueUrl,
      expect.any(String),
    );
    expect(fakes.createTask).not.toHaveBeenCalled();
  });

  it('does not list a mail sender-address match, so it neither checks the conversation nor comments on the task', async () => {
    const fakes = fakesWith({
      search: jest.fn(async () => [task]),
      taskRecordsConversation: jest.fn(async () => false),
    });

    await run(
      fakes,
      chatMessage('m1', {
        channel: 'gmail',
        conversationId: 'thread-T2',
        senderAddress: 'sender@example.com',
        senderDisplayName: null,
      }),
    );

    expect(fakes.search).not.toHaveBeenCalledWith(
      expect.anything(),
      'sender@example.com',
    );
    expect(fakes.taskRecordsConversation).not.toHaveBeenCalled();
    expect(fakes.commentOnTask).not.toHaveBeenCalled();
    expect(fakes.createTask).toHaveBeenCalledTimes(1);
  });
});
