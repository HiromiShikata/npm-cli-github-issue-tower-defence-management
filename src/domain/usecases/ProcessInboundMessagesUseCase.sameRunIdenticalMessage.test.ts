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

const message = (
  messageId: string,
  overrides: Partial<InboundMessage> = {},
): InboundMessage => ({
  messageId,
  channel: 'chat',
  conversationId: `spaces/space-${messageId}/threads/thread-${messageId}`,
  senderAddress: 'alerts@example-client.test',
  sentAtIso: '2026-12-25T00:00:00Z',
  subject: 'Monitoring alert',
  body: 'Monitoring alert: sample page changed.',
  labelIds: [],
  isSentByMailbox: false,
  senderDisplayName: 'Sample Alert Bot',
  ...overrides,
});

const createdTask: CandidateTask = {
  issueUrl: 'https://github.com/example-owner/example-repo/issues/42',
  title: 'Created task',
};

type Fakes = {
  triage: jest.Mock;
  search: jest.Mock;
  recordingSearch: jest.Mock;
  taskRecordsConversation: jest.Mock;
  commentOnTask: jest.Mock;
  createTask: jest.Mock;
  processed: Set<string>;
  markProcessed: jest.Mock;
};

const fakesWith = (): Fakes => {
  const processed = new Set<string>();
  return {
    triage: jest.fn(async ({ prompt }: { prompt: string }) => ({
      rawText: JSON.stringify({
        judgements: [...prompt.matchAll(/messageId: (\S+)/g)].map(
          ([, messageId]) => ({
            messageId,
            category: 'action',
            candidateIssueUrl: 'new',
          }),
        ),
      }),
      inputTokens: 1,
      outputTokens: 1,
    })),
    search: jest.fn(async () => []),
    recordingSearch: jest.fn(async () => []),
    taskRecordsConversation: jest.fn(async () => false),
    commentOnTask: jest.fn(async () => undefined),
    createTask: jest.fn(async () => createdTask),
    processed,
    markProcessed: jest.fn(async (keys: string[]) => {
      keys.forEach((key) => processed.add(key));
    }),
  };
};

const useCaseWith = (fakes: Fakes) => {
  const taskRepository: InboundTaskRepository = {
    searchOpenTasksMentioning: fakes.search,
    searchOpenTasksRecordingConversation: fakes.recordingSearch,
    taskRecordsConversation: fakes.taskRecordsConversation,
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

describe('ProcessInboundMessagesUseCase same-run identical messages', () => {
  it('merges identical chat messages from one sender across four chat spaces into one task', async () => {
    const fakes = fakesWith();
    const useCase = useCaseWith(fakes);

    await useCase.execute({
      project,
      triageModel: 'claude-haiku-5-5',
      criteriaText: 'criteria',
      messages: [
        message('m1', { conversationId: 'spaces/one/threads/one' }),
        message('m2', { conversationId: 'spaces/two/threads/two' }),
        message('m3', { conversationId: 'spaces/three/threads/three' }),
        message('m4', { conversationId: 'spaces/four/threads/four' }),
      ],
      reserveNewTask: () => true,
    });

    expect(fakes.createTask).toHaveBeenCalledTimes(1);
    expect(fakes.commentOnTask).toHaveBeenCalledTimes(3);
    expect(fakes.commentOnTask).toHaveBeenCalledWith(
      createdTask.issueUrl,
      expect.any(String),
    );
    expect(
      fakes.commentOnTask.mock.calls.every(
        ([issueUrl]: [string]) => issueUrl === createdTask.issueUrl,
      ),
    ).toBe(true);
  });

  it('creates separate tasks when message identity fields differ', async () => {
    const cases: Array<{
      name: string;
      messages: [InboundMessage, InboundMessage];
    }> = [
      {
        name: 'different bodies',
        messages: [
          message('m1', { body: 'Monitoring alert: first sample changed.' }),
          message('m2', { body: 'Monitoring alert: second sample changed.' }),
        ],
      },
      {
        name: 'different sender addresses',
        messages: [
          message('m1', { senderAddress: 'alerts-one@example-client.test' }),
          message('m2', { senderAddress: 'alerts-two@example-client.test' }),
        ],
      },
      {
        name: 'different Gmail subjects',
        messages: [
          message('m1', {
            channel: 'gmail',
            subject: 'First monitoring alert',
          }),
          message('m2', {
            channel: 'gmail',
            subject: 'Second monitoring alert',
          }),
        ],
      },
    ];

    for (const testCase of cases) {
      const fakes = fakesWith();
      const useCase = useCaseWith(fakes);

      await useCase.execute({
        project,
        triageModel: 'claude-haiku-5-5',
        criteriaText: 'criteria',
        messages: testCase.messages,
        reserveNewTask: () => true,
      });

      expect(fakes.createTask).toHaveBeenCalledTimes(2);
    }
  });

  it('creates separate tasks for empty-body Gmail messages with the same subject', async () => {
    const fakes = fakesWith();
    const useCase = useCaseWith(fakes);

    await useCase.execute({
      project,
      triageModel: 'claude-haiku-5-5',
      criteriaText: 'criteria',
      messages: [
        message('gmail-1', {
          channel: 'gmail',
          senderAddress: 'sender@example.com',
          subject: 'Scan',
          body: '  ',
        }),
        message('gmail-2', {
          channel: 'gmail',
          senderAddress: 'sender@example.com',
          subject: 'Scan',
          body: '',
        }),
      ],
      reserveNewTask: () => true,
    });

    expect(fakes.createTask).toHaveBeenCalledTimes(2);
    expect(fakes.commentOnTask).not.toHaveBeenCalled();
  });

  it('creates separate tasks for empty-body chat messages from different spaces', async () => {
    const fakes = fakesWith();
    const useCase = useCaseWith(fakes);

    await useCase.execute({
      project,
      triageModel: 'claude-haiku-5-5',
      criteriaText: 'criteria',
      messages: [
        message('chat-1', {
          senderAddress: 'sender@example.com',
          conversationId: 'spaces/space-a/threads/chat-1',
          body: '\t',
        }),
        message('chat-2', {
          senderAddress: 'sender@example.com',
          conversationId: 'spaces/space-b/threads/chat-2',
          body: '  \n',
        }),
      ],
      reserveNewTask: () => true,
    });

    expect(fakes.createTask).toHaveBeenCalledTimes(2);
    expect(fakes.commentOnTask).not.toHaveBeenCalled();
  });

  it('merges non-empty chat messages from different spaces into one task', async () => {
    const fakes = fakesWith();
    const useCase = useCaseWith(fakes);

    await useCase.execute({
      project,
      triageModel: 'claude-haiku-5-5',
      criteriaText: 'criteria',
      messages: [
        message('chat-1', {
          senderAddress: 'sender@example.com',
          conversationId: 'spaces/space-a/threads/chat-1',
          body: 'Fictitious scan result',
        }),
        message('chat-2', {
          senderAddress: 'sender@example.com',
          conversationId: 'spaces/space-b/threads/chat-2',
          body: 'Fictitious scan result',
        }),
      ],
      reserveNewTask: () => true,
    });

    expect(fakes.createTask).toHaveBeenCalledTimes(1);
    expect(fakes.commentOnTask).toHaveBeenCalledTimes(1);
    expect(fakes.commentOnTask).toHaveBeenCalledWith(
      createdTask.issueUrl,
      expect.any(String),
    );
  });
});
