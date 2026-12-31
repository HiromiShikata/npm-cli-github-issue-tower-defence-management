import type {
  CandidateTask,
  InboundMessage,
} from '../entities/inboundMessage/InboundMessage';
import type { InboundIngestProjectConfig } from '../entities/inboundMessage/InboundIngestConfig';
import type { InboundNextActionRepository } from './adapter-interfaces/InboundNextActionRepository';
import type { InboundProcessedStateRepository } from './adapter-interfaces/InboundProcessedStateRepository';
import type { InboundTaskRepository } from './adapter-interfaces/InboundTaskRepository';
import type { InboundTriageRepository } from './adapter-interfaces/InboundTriageRepository';
import { ProcessInboundMessagesUseCase } from './ProcessInboundMessagesUseCase';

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

const phoneNumber = '09000000001';
const task: CandidateTask = {
  issueUrl: 'https://github.com/example-owner/example-tasks/issues/42',
  title: 'Example lead request',
};
const digest: CandidateTask = {
  issueUrl: 'https://github.com/example-owner/example-tasks/issues/43',
  title: '連絡の記録（宛先なし） 2026-12-22',
};
const otherTask: CandidateTask = {
  issueUrl: 'https://github.com/example-owner/example-tasks/issues/44',
  title: 'Example Co follow-up',
};
const threadTask: CandidateTask = {
  issueUrl: 'https://github.com/example-owner/example-tasks/issues/45',
  title: 'Example Co thread task',
};

const callNotice: InboundMessage = {
  messageId: 'call-notice-1',
  channel: 'gmail',
  conversationId: 'call-thread-1',
  senderAddress: 'notification@example.test',
  sentAtIso: '2026-12-22T00:00:00Z',
  subject: `(${phoneNumber})さんから着信`,
  body: `(${phoneNumber})さんから着信がありました。`,
  labelIds: [],
  isSentByMailbox: false,
  senderDisplayName: null,
};

type RunOptions = {
  inbound?: InboundMessage;
  mentioningTasks?: CandidateTask[];
  sentMessageTasks?: CandidateTask[];
  conversationTasks?: CandidateTask[];
  digestTask?: CandidateTask | null;
  judgement?: {
    category: 'action' | 'ignore' | 'record';
    candidateIssueUrl?: string | null;
  };
  gateWorkNeeded?: boolean;
};

const run = async ({
  inbound = callNotice,
  mentioningTasks = [],
  sentMessageTasks = [],
  conversationTasks = [],
  digestTask = null,
  judgement = { category: 'record', candidateIssueUrl: null },
  gateWorkNeeded,
}: RunOptions = {}) => {
  const searchOpenTasksMentioning = jest.fn(
    async (
      _repository: { taskRepository: string; projectUrl: string },
      searchText: string,
      options?: {
        includeComments?: boolean;
        includeInboundWrittenComments?: boolean;
      },
    ) =>
      searchText === phoneNumber &&
      (options?.includeComments === true || options === undefined)
        ? mentioningTasks
        : [],
  );
  const commentOnTask = jest.fn(async () => undefined);
  const createTask = jest.fn(async () => digest);
  const findTaskByExactTitleUpdatedSince = jest.fn(async () => digestTask);
  const clearNextActionIfSet = jest.fn(async () => true);
  const triageRepository: InboundTriageRepository = {
    runTriage: jest.fn(async () => ({
      rawText: JSON.stringify({
        judgements: [
          {
            messageId: inbound.messageId,
            ...judgement,
          },
        ],
      }),
      inputTokens: 1,
      outputTokens: 1,
    })),
  };
  const taskRepository: InboundTaskRepository = {
    searchOpenTasksMentioning,
    searchOpenTasksRecordingConversation: jest.fn(
      async () => conversationTasks,
    ),
    searchOpenTasksMentioningSentMessages: jest.fn(
      async () => sentMessageTasks,
    ),
    findTaskByExactTitleUpdatedSince,
    commentOnTask,
    createTask,
  };
  const processedStateRepository: InboundProcessedStateRepository = {
    isProcessed: jest.fn(async () => false),
    markProcessed: jest.fn(async () => undefined),
  };
  const nextActionRepository: InboundNextActionRepository = {
    clearNextActionIfSet,
  };

  const result = await new ProcessInboundMessagesUseCase({
    taskRepository,
    triageRepository,
    processedStateRepository,
    threadIdOfRfcMessageId: jest.fn(async () => null),
    nextActionRepository,
    skippedMessageLog: { append: jest.fn(async () => undefined) },
    ...(gateWorkNeeded === undefined
      ? {}
      : {
          workNeedGate: {
            repository: {
              judge: jest.fn(async () => ({
                text: JSON.stringify({
                  workNeeded: gateWorkNeeded,
                  duty: 'duty',
                  reason: 'reason',
                  category: judgement.category,
                }),
                inputTokens: 1,
                outputTokens: 1,
                latencyMs: 0,
              })),
            },
            config: { model: 'gate-model', skillsDirectoryPath: '/unused' },
            readDutiesText: () => 'duty: description',
            decisionLog: { append: jest.fn(async () => undefined) },
          },
        }),
  }).execute({
    project,
    triageModel: 'triage-model',
    criteriaText: 'criteria',
    messages: [inbound],
    reserveNewTask: () => true,
  });

  return {
    result,
    searchOpenTasksMentioning,
    commentOnTask,
    createTask,
    findTaskByExactTitleUpdatedSince,
    clearNextActionIfSet,
  };
};

describe('ProcessInboundMessagesUseCase call notice phone routing', () => {
  it('keeps a work-needed call notice on the phone-matched open task without creating a task', async () => {
    const fakes = await run({
      mentioningTasks: [task],
      judgement: { category: 'record', candidateIssueUrl: null },
      gateWorkNeeded: true,
    });

    expect(fakes.commentOnTask).toHaveBeenCalledWith(
      task.issueUrl,
      expect.any(String),
    );
    expect(fakes.clearNextActionIfSet).toHaveBeenCalledWith(task.issueUrl);
    expect(fakes.createTask).not.toHaveBeenCalled();
  });

  it('records a call notice on the open task found by its phone number in a comment', async () => {
    const fakes = await run({ mentioningTasks: [task] });

    expect(fakes.searchOpenTasksMentioning).toHaveBeenCalledWith(
      project,
      phoneNumber,
      { includeComments: true, includeInboundWrittenComments: true },
    );
    expect(fakes.commentOnTask).toHaveBeenCalledWith(
      task.issueUrl,
      expect.any(String),
    );
    expect(fakes.findTaskByExactTitleUpdatedSince).not.toHaveBeenCalled();
    expect(fakes.createTask).not.toHaveBeenCalled();
    expect(fakes.clearNextActionIfSet).toHaveBeenCalledWith(task.issueUrl);
  });

  it('routes a carrier SMS call notice subject containing 着信 and a phone number', async () => {
    const fakes = await run({
      inbound: {
        ...callNotice,
        messageId: 'carrier-call-notice-1',
        subject: '着信通知 09000000001',
        body: '09000000001 から着信がありました',
      },
      mentioningTasks: [task],
    });

    expect(fakes.searchOpenTasksMentioning).toHaveBeenCalledWith(
      project,
      phoneNumber,
      { includeComments: true, includeInboundWrittenComments: true },
    );
    expect(fakes.commentOnTask).toHaveBeenCalledWith(
      task.issueUrl,
      expect.any(String),
    );
    expect(fakes.clearNextActionIfSet).toHaveBeenCalledWith(task.issueUrl);
    expect(fakes.findTaskByExactTitleUpdatedSince).not.toHaveBeenCalled();
  });

  it('enables inbound-written comments for a platform identifier search', async () => {
    const fakes = await run({
      inbound: {
        ...callNotice,
        messageId: 'call-notice-with-platform-id-1',
        subject: `(${phoneNumber})さんから着信 application number 123456`,
      },
      mentioningTasks: [task],
    });

    expect(fakes.searchOpenTasksMentioning).toHaveBeenCalledWith(
      project,
      '123456',
      { includeComments: true, includeInboundWrittenComments: true },
    );
    expect(fakes.searchOpenTasksMentioning).not.toHaveBeenCalledWith(
      project,
      '123456',
      { includeComments: true },
    );
  });

  it('records a call notice with no matching task on the open digest', async () => {
    const fakes = await run({ digestTask: digest });

    expect(fakes.commentOnTask).not.toHaveBeenCalled();
    expect(fakes.findTaskByExactTitleUpdatedSince).not.toHaveBeenCalled();
    expect(fakes.createTask).not.toHaveBeenCalled();
    expect(fakes.result.outcomes[0]).toMatchObject({ outcome: 'ignored' });
  });

  it('uses the triage destination for a non-call email containing a phone number', async () => {
    const fakes = await run({
      inbound: {
        ...callNotice,
        messageId: 'quote-1',
        subject: 'Example Co quote 09000000001',
      },
      mentioningTasks: [task],
      sentMessageTasks: [otherTask],
      judgement: { category: 'action', candidateIssueUrl: otherTask.issueUrl },
    });

    expect(fakes.searchOpenTasksMentioning).toHaveBeenCalledWith(
      project,
      phoneNumber,
    );
    expect(fakes.commentOnTask).toHaveBeenCalledWith(
      otherTask.issueUrl,
      expect.any(String),
    );
    expect(fakes.commentOnTask).not.toHaveBeenCalledWith(
      task.issueUrl,
      expect.any(String),
    );
    expect(fakes.clearNextActionIfSet).toHaveBeenCalledWith(otherTask.issueUrl);
  });

  it('does not record a non-call email on the phone-matched task when triage ignores it', async () => {
    const fakes = await run({
      inbound: {
        ...callNotice,
        messageId: 'quote-2',
        subject: 'Example Co quote 09000000001',
      },
      mentioningTasks: [task],
      judgement: { category: 'ignore' },
    });

    expect(fakes.searchOpenTasksMentioning).toHaveBeenCalledWith(
      project,
      phoneNumber,
    );
    expect(fakes.commentOnTask).not.toHaveBeenCalledWith(
      task.issueUrl,
      expect.any(String),
    );
    expect(fakes.clearNextActionIfSet).not.toHaveBeenCalled();
  });

  it('keeps the triage destination for a call notice action', async () => {
    const fakes = await run({
      mentioningTasks: [task],
      sentMessageTasks: [otherTask],
      judgement: { category: 'action', candidateIssueUrl: otherTask.issueUrl },
    });

    expect(fakes.searchOpenTasksMentioning).toHaveBeenCalledWith(
      project,
      phoneNumber,
      { includeComments: true, includeInboundWrittenComments: true },
    );
    expect(fakes.commentOnTask).toHaveBeenCalledWith(
      otherTask.issueUrl,
      expect.any(String),
    );
    expect(fakes.commentOnTask).not.toHaveBeenCalledWith(
      task.issueUrl,
      expect.any(String),
    );
  });

  it('records a call notice on every phone-matched task without using the digest', async () => {
    const secondTask: CandidateTask = {
      issueUrl: 'https://github.com/example-owner/example-tasks/issues/46',
      title: 'Example Co second lead request',
    };
    const fakes = await run({
      mentioningTasks: [task, secondTask],
      digestTask: digest,
      judgement: { category: 'record', candidateIssueUrl: null },
    });

    expect(fakes.commentOnTask).toHaveBeenCalledWith(
      task.issueUrl,
      expect.any(String),
    );
    expect(fakes.commentOnTask).toHaveBeenCalledWith(
      secondTask.issueUrl,
      expect.any(String),
    );
    expect(fakes.clearNextActionIfSet).toHaveBeenCalledWith(task.issueUrl);
    expect(fakes.clearNextActionIfSet).toHaveBeenCalledWith(
      secondTask.issueUrl,
    );
    expect(fakes.findTaskByExactTitleUpdatedSince).not.toHaveBeenCalled();
    expect(fakes.createTask).not.toHaveBeenCalled();
  });

  it('records a call notice on every phone-matched task despite another conversation match', async () => {
    const secondTask: CandidateTask = {
      issueUrl: 'https://github.com/example-owner/example-tasks/issues/47',
      title: 'Example Co second lead request',
    };
    const fakes = await run({
      mentioningTasks: [task, secondTask],
      conversationTasks: [threadTask],
      digestTask: digest,
      judgement: { category: 'record', candidateIssueUrl: null },
    });

    expect(fakes.commentOnTask).toHaveBeenCalledWith(
      task.issueUrl,
      expect.any(String),
    );
    expect(fakes.commentOnTask).toHaveBeenCalledWith(
      secondTask.issueUrl,
      expect.any(String),
    );
    expect(fakes.clearNextActionIfSet).toHaveBeenCalledWith(task.issueUrl);
    expect(fakes.clearNextActionIfSet).toHaveBeenCalledWith(
      secondTask.issueUrl,
    );
    expect(fakes.findTaskByExactTitleUpdatedSince).not.toHaveBeenCalled();
    expect(fakes.createTask).not.toHaveBeenCalled();
  });

  it('records a call notice once on the phone-matched task named by triage', async () => {
    const fakes = await run({
      mentioningTasks: [task],
      judgement: { category: 'record', candidateIssueUrl: task.issueUrl },
    });

    expect(fakes.commentOnTask.mock.calls).toEqual([
      [task.issueUrl, expect.any(String)],
    ]);
    expect(fakes.clearNextActionIfSet).toHaveBeenCalledTimes(1);
    expect(fakes.clearNextActionIfSet).toHaveBeenCalledWith(task.issueUrl);
    expect(fakes.findTaskByExactTitleUpdatedSince).not.toHaveBeenCalled();
    expect(fakes.createTask).not.toHaveBeenCalled();
  });
});
