import type {
  CandidateTask,
  InboundMessage,
} from '../entities/inboundMessage/InboundMessage';
import type { InboundIngestProjectConfig } from '../entities/inboundMessage/InboundIngestConfig';
import type { InboundIssueStatusRepository } from './adapter-interfaces/InboundIssueStatusRepository';
import type { InboundProcessedStateRepository } from './adapter-interfaces/InboundProcessedStateRepository';
import type { InboundTaskRepository } from './adapter-interfaces/InboundTaskRepository';
import type { InboundTriageRepository } from './adapter-interfaces/InboundTriageRepository';
import { InboundSearchRateLimitError } from '../services/inboundMessage/inboundSearchRateLimit';
import {
  inboundNewTaskTitleOf,
  inboundTaskCommentBodyOf,
} from '../services/inboundMessage/inboundTaskComment';
import { inboundOwnerReplyMarkerOf } from '../services/inboundMessage/inboundOwnerReplyTask';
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

const anything = (): unknown => expect.any(Array);
const stringContaining = (text: string): unknown =>
  expect.stringContaining(text);

const message = (messageId: string): InboundMessage => ({
  messageId,
  channel: 'gmail',
  conversationId: `thread-${messageId}`,
  senderAddress: 'sender@example.com',
  senderDisplayName: null,
  sentAtIso: '2026-12-18T01:02:03Z',
  subject: 'SMS 090-1234-5678',
  body: 'body',
  labelIds: [],
  isSentByMailbox: false,
});

const ownerHeldTask: CandidateTask = {
  issueUrl: 'https://github.com/o/r/issues/1',
  title: 'owner held',
};
const otherTask: CandidateTask = {
  issueUrl: 'https://github.com/o/r/issues/2',
  title: 'other',
};
const createdReplyUrl = 'https://github.com/o/r/issues/9';
const existingReplyUrl = 'https://github.com/o/r/issues/7';

const actionJudgement = (messageId: string, candidateIssueUrl: string) =>
  JSON.stringify({
    judgements: [{ messageId, category: 'action', candidateIssueUrl }],
  });

const recordJudgement = (messageId: string, candidateIssueUrl: string) =>
  JSON.stringify({
    judgements: [{ messageId, category: 'record', candidateIssueUrl }],
  });

type Setup = {
  rawTriageText: string;
  thread?: CandidateTask[];
  status?: { status: string | null; isClosed: boolean } | null;
  readStatusError?: Error;
  ownerReplyCandidates?: CandidateTask[];
  ownerHeldTask?: CandidateTask;
  searchError?: Error;
  createTaskError?: Error;
  withOwnerReplyDependencies?: boolean;
};

const buildUseCase = (setup: Setup) => {
  const heldTask = setup.ownerHeldTask ?? ownerHeldTask;
  const processed = new Set<string>();
  const comment = jest.fn(async (_url: string, _body: string) => undefined);
  const createTask = jest.fn(async (_input: { body: string }) => {
    if (setup.createTaskError) throw setup.createTaskError;
    return { issueUrl: createdReplyUrl, title: 'created' };
  });
  const search = jest.fn(
    async (
      _repo: { taskRepository: string; projectUrl: string },
      text: string,
    ) => {
      if (text.includes('inbound-owner-reply-thread')) {
        if (setup.searchError) throw setup.searchError;
        return setup.ownerReplyCandidates ?? [];
      }
      return text === '09012345678' ? [otherTask, heldTask] : [];
    },
  );
  const readIssueStatus = jest.fn(async (_url: string) => {
    if (setup.readStatusError) throw setup.readStatusError;
    return setup.status === undefined
      ? { status: 'Todo by human', isClosed: false }
      : setup.status;
  });
  const updateIssueStatus = jest.fn(async () => undefined);
  const triage = jest.fn(async () => ({
    rawText: setup.rawTriageText,
    inputTokens: 1,
    outputTokens: 1,
  }));
  const taskRepository: InboundTaskRepository = {
    searchOpenTasksMentioning: search,
    searchOpenTasksRecordingConversation: jest.fn(
      async (
        _repo: { taskRepository: string; projectUrl: string },
        text: string,
      ) => (text === 'thread-m1' && setup.thread ? setup.thread : []),
    ),
    findTaskByExactTitleUpdatedSince: jest.fn(async () => null),
    commentOnTask: comment,
    createTask,
  };
  const triageRepository: InboundTriageRepository = { runTriage: triage };
  const processedStateRepository: InboundProcessedStateRepository = {
    isProcessed: async (key) => processed.has(key),
    markProcessed: async (keys) => {
      keys.forEach((key) => processed.add(key));
    },
  };
  const issueStatusRepository: InboundIssueStatusRepository = {
    readIssueStatus,
    updateIssueStatus,
  };
  const dependencies: ProcessInboundMessagesDependencies = {
    triageRepository,
    taskRepository,
    processedStateRepository,
    threadIdOfRfcMessageId: jest.fn(async () => null),
    ...(setup.withOwnerReplyDependencies === false
      ? {}
      : { issueStatusRepository }),
    ownerReplyTask: {
      bodyNote: 'Owner reply task body note for tests.',
    },
  };
  return {
    useCase: new ProcessInboundMessagesUseCase(dependencies),
    processed,
    comment,
    createTask,
    search,
    readIssueStatus,
    updateIssueStatus,
  };
};

const execute = (
  setup: Setup,
  messages: InboundMessage[],
): Promise<{
  outcomes: InboundMessageOutcome[];
  built: ReturnType<typeof buildUseCase>;
}> => {
  const built = buildUseCase(setup);
  return built.useCase
    .execute({
      project,
      triageModel: 'claude-haiku-5-5',
      criteriaText: 'criteria',
      messages,
      reserveNewTask: () => true,
    })
    .then((result) => ({ outcomes: result.outcomes, built }));
};

describe('ProcessInboundMessagesUseCase owner reply task at receipt', () => {
  it('searches owner reply tasks in the owner-held issue repository', async () => {
    const ownerHeldTaskInOtherRepository: CandidateTask = {
      issueUrl: 'https://github.com/example-owner/other-repo/issues/11',
      title: 'owner held in another repository',
    };
    const { built } = await execute(
      {
        rawTriageText: actionJudgement(
          'm1',
          ownerHeldTaskInOtherRepository.issueUrl,
        ),
        ownerHeldTask: ownerHeldTaskInOtherRepository,
      },
      [message('m1')],
    );

    expect(built.search).toHaveBeenCalledWith(
      {
        taskRepository: 'example-owner/other-repo',
        projectUrl: project.projectUrl,
      },
      expect.stringContaining('inbound-owner-reply-thread'),
    );
  });

  it.each(['Todo by human', 'In Tmux by human'])(
    'creates one owner reply task in the recorded issue repository when the recorded issue is %s',
    async (status) => {
      const { outcomes, built } = await execute(
        {
          rawTriageText: actionJudgement('m1', ownerHeldTask.issueUrl),
          status: { status, isClosed: false },
        },
        [message('m1')],
      );
      expect(built.readIssueStatus).toHaveBeenCalledTimes(1);
      expect(built.readIssueStatus).toHaveBeenCalledWith(
        ownerHeldTask.issueUrl,
      );
      expect(built.createTask).toHaveBeenCalledTimes(1);
      expect(built.createTask).toHaveBeenCalledWith({
        taskRepository: 'o/r',
        title: inboundNewTaskTitleOf(message('m1')),
        body: stringContaining(`${inboundOwnerReplyMarkerOf('thread-m1')}\n`),
        labelNames: anything(),
      });
      const body = built.createTask.mock.calls[0][0];
      expect(body.body).toContain(ownerHeldTask.issueUrl);
      expect(body.body).toContain('sender@example.com');
      expect(body.body).toContain('2026-12-18T01:02:03Z');
      expect(body.body).toContain('gmail:m1');
      expect(body.body).toContain('Owner reply task body note for tests.');
      expect(built.comment).toHaveBeenCalledWith(
        createdReplyUrl,
        inboundTaskCommentBodyOf(message('m1')),
      );
      expect(outcomes).toEqual([
        {
          messageKey: 'gmail:m1',
          outcome: 'ownerReplyTaskRouted',
          issueUrl: ownerHeldTask.issueUrl,
          ownerReplyIssueUrl: createdReplyUrl,
          createdOwnerReplyTask: true,
        },
      ]);
      expect(built.updateIssueStatus).not.toHaveBeenCalled();
    },
  );

  it('reuses the existing owner reply task of the same thread and creates no other', async () => {
    const { outcomes, built } = await execute(
      {
        rawTriageText: actionJudgement('m1', ownerHeldTask.issueUrl),
        ownerReplyCandidates: [
          {
            issueUrl: existingReplyUrl,
            title: 'owner reply',
            summary: inboundOwnerReplyMarkerOf('thread-m1'),
          },
        ],
      },
      [message('m1')],
    );
    expect(built.createTask).not.toHaveBeenCalled();
    expect(built.comment).toHaveBeenCalledWith(
      existingReplyUrl,
      inboundTaskCommentBodyOf(message('m1')),
    );
    expect(outcomes).toEqual([
      {
        messageKey: 'gmail:m1',
        outcome: 'ownerReplyTaskRouted',
        issueUrl: ownerHeldTask.issueUrl,
        ownerReplyIssueUrl: existingReplyUrl,
        createdOwnerReplyTask: false,
      },
    ]);
  });

  it('does not reuse an owner reply task whose marker belongs to a longer thread key', async () => {
    const { built } = await execute(
      {
        rawTriageText: actionJudgement('m1', ownerHeldTask.issueUrl),
        ownerReplyCandidates: [
          {
            issueUrl: existingReplyUrl,
            title: 'owner reply of another thread',
            summary: inboundOwnerReplyMarkerOf('thread-m1-extended'),
          },
        ],
      },
      [message('m1')],
    );
    expect(built.createTask).toHaveBeenCalledTimes(1);
    expect(built.comment).not.toHaveBeenCalledWith(
      existingReplyUrl,
      expect.anything(),
    );
  });

  it('routes an action on a single thread match the same way', async () => {
    const { outcomes, built } = await execute(
      {
        rawTriageText: actionJudgement('m1', ownerHeldTask.issueUrl),
        thread: [ownerHeldTask],
      },
      [message('m1')],
    );
    expect(built.createTask).toHaveBeenCalledTimes(1);
    expect(outcomes).toEqual([
      {
        messageKey: 'gmail:m1',
        outcome: 'ownerReplyTaskRouted',
        issueUrl: ownerHeldTask.issueUrl,
        ownerReplyIssueUrl: createdReplyUrl,
        createdOwnerReplyTask: true,
      },
    ]);
  });

  it.each([
    ['Preparation'],
    ['Todo'],
    ['Awaiting Owner'],
    ['Awaiting Workspace'],
    ['Done'],
    [null],
  ])(
    'leaves an action on an issue in status %p exactly as today',
    async (status) => {
      const { outcomes, built } = await execute(
        {
          rawTriageText: actionJudgement('m1', ownerHeldTask.issueUrl),
          status: { status, isClosed: false },
        },
        [message('m1')],
      );
      expect(built.readIssueStatus).toHaveBeenCalledTimes(1);
      expect(built.createTask).not.toHaveBeenCalled();
      expect(built.comment).toHaveBeenCalledTimes(1);
      expect(built.comment).toHaveBeenCalledWith(
        ownerHeldTask.issueUrl,
        inboundTaskCommentBodyOf(message('m1')),
      );
      expect(outcomes).toEqual([
        {
          messageKey: 'gmail:m1',
          outcome: 'actionOnExistingTask',
          issueUrl: ownerHeldTask.issueUrl,
        },
      ]);
    },
  );

  it('does not read a status or route a record on an owner-held issue, since a record queues no wake', async () => {
    const { outcomes, built } = await execute(
      { rawTriageText: recordJudgement('m1', ownerHeldTask.issueUrl) },
      [message('m1')],
    );
    expect(built.readIssueStatus).not.toHaveBeenCalled();
    expect(built.createTask).not.toHaveBeenCalled();
    expect(outcomes).toEqual([
      {
        messageKey: 'gmail:m1',
        outcome: 'recorded',
        issueUrl: ownerHeldTask.issueUrl,
      },
    ]);
  });

  it('does not read a status for an action that creates a new task', async () => {
    const { outcomes, built } = await execute(
      { rawTriageText: actionJudgement('m1', 'new') },
      [message('m1')],
    );
    expect(built.readIssueStatus).not.toHaveBeenCalled();
    expect(outcomes[0].outcome).toBe('taskCreated');
  });

  it('keeps today outcome for an owner-held action when no status repository is configured', async () => {
    const { outcomes, built } = await execute(
      {
        rawTriageText: actionJudgement('m1', ownerHeldTask.issueUrl),
        withOwnerReplyDependencies: false,
      },
      [message('m1')],
    );
    expect(built.createTask).not.toHaveBeenCalled();
    expect(outcomes).toEqual([
      {
        messageKey: 'gmail:m1',
        outcome: 'actionOnExistingTask',
        issueUrl: ownerHeldTask.issueUrl,
      },
    ]);
  });

  it('reports a failed status read for that message and still processes the others', async () => {
    const { outcomes, built } = await execute(
      {
        rawTriageText: JSON.stringify({
          judgements: [
            {
              messageId: 'm1',
              category: 'action',
              candidateIssueUrl: ownerHeldTask.issueUrl,
            },
            {
              messageId: 'm2',
              category: 'record',
              candidateIssueUrl: otherTask.issueUrl,
            },
          ],
        }),
        readStatusError: new Error('status boom'),
      },
      [message('m1'), { ...message('m2'), sentAtIso: '2026-12-18T01:02:04Z' }],
    );
    expect(outcomes).toEqual(
      expect.arrayContaining([
        { messageKey: 'gmail:m1', outcome: 'failed', reason: 'status boom' },
        {
          messageKey: 'gmail:m2',
          outcome: 'recorded',
          issueUrl: otherTask.issueUrl,
        },
      ]),
    );
    expect(built.createTask).not.toHaveBeenCalled();
    expect(built.processed.has('gmail:m1')).toBe(false);
    expect(built.processed.has('gmail:m2')).toBe(true);
  });

  it('reports a failed owner reply creation and does not mark the message processed', async () => {
    const { outcomes, built } = await execute(
      {
        rawTriageText: actionJudgement('m1', ownerHeldTask.issueUrl),
        createTaskError: new Error('create boom'),
      },
      [message('m1')],
    );
    expect(outcomes).toEqual([
      { messageKey: 'gmail:m1', outcome: 'failed', reason: 'create boom' },
    ]);
    expect(built.processed.has('gmail:m1')).toBe(false);
  });

  it('reports a search rate limit during the owner reply lookup as searchRateLimited', async () => {
    const { outcomes, built } = await execute(
      {
        rawTriageText: actionJudgement('m1', ownerHeldTask.issueUrl),
        searchError: new InboundSearchRateLimitError(
          'search limited',
          1700000000,
        ),
      },
      [message('m1')],
    );
    expect(outcomes).toEqual([
      {
        messageKey: 'gmail:m1',
        outcome: 'searchRateLimited',
        reason: 'search limited',
        resetAtEpochSeconds: 1700000000,
      },
    ]);
    expect(built.createTask).not.toHaveBeenCalled();
    expect(built.processed.has('gmail:m1')).toBe(false);
  });
});
