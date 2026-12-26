import type {
  CandidateTask,
  InboundMessage,
} from '../entities/inboundMessage/InboundMessage';
import type { InboundIngestProjectConfig } from '../entities/inboundMessage/InboundIngestConfig';
import type { InboundProcessedStateRepository } from './adapter-interfaces/InboundProcessedStateRepository';
import type { InboundTaskRepository } from './adapter-interfaces/InboundTaskRepository';
import type {
  InboundTriageRepository,
  InboundTriageRunResult,
} from './adapter-interfaces/InboundTriageRepository';
import { ProcessInboundMessagesUseCase } from './ProcessInboundMessagesUseCase';
import { withDistinctiveNameExtraction } from './inboundTriageTestHelper';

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

const task = (issueNumber: string, title: string): CandidateTask => ({
  issueUrl: `https://github.com/example-owner/example-tasks/issues/${issueNumber}`,
  title,
});

const gmailMessage = (subject: string, body: string): InboundMessage => ({
  messageId: 'm1',
  channel: 'gmail',
  conversationId: 'conversation-1',
  senderAddress: 'sender@example.com',
  sentAtIso: '2026-12-22T00:00:00Z',
  subject,
  body,
  labelIds: [],
  isSentByMailbox: false,
  senderDisplayName: null,
});

const run = async ({
  inbound,
  candidate,
  matchingTerm,
  matchingOptions,
  useBatchedSearch,
}: {
  inbound: InboundMessage;
  candidate: CandidateTask;
  matchingTerm: string;
  matchingOptions: {
    includeComments?: boolean;
    includeInboundWrittenComments?: boolean;
    includeTitle?: boolean;
  };
  useBatchedSearch?: boolean;
}) => {
  const comment = jest.fn(async () => undefined);
  const triage = jest.fn<
    Promise<InboundTriageRunResult>,
    [{ model: string; prompt: string }]
  >(async () => ({
    rawText: JSON.stringify({
      judgements: [
        {
          messageId: inbound.messageId,
          category: 'record',
          candidateIssueUrl: candidate.issueUrl,
        },
      ],
    }),
    inputTokens: 1,
    outputTokens: 1,
  }));
  const searchOpenTasksMentioning = jest.fn(
    async (
      _repository: { taskRepository: string; projectUrl: string },
      term: string,
      options?: {
        includeComments?: boolean;
        includeInboundWrittenComments?: boolean;
        includeTitle?: boolean;
      },
    ) =>
      term === matchingTerm &&
      !useBatchedSearch &&
      JSON.stringify(options) === JSON.stringify(matchingOptions)
        ? [candidate]
        : [],
  );
  const searchOpenTasksMentioningAny = jest.fn(
    async (
      _repository: { taskRepository: string; projectUrl: string },
      terms: string[],
      options?: {
        includeComments?: boolean;
        includeInboundWrittenComments?: boolean;
        includeTitle?: boolean;
      },
    ) =>
      useBatchedSearch &&
      terms.includes(matchingTerm) &&
      JSON.stringify(options) === JSON.stringify(matchingOptions)
        ? [candidate]
        : [],
  );
  const taskRepository: InboundTaskRepository = {
    searchOpenTasksMentioning,
    ...(useBatchedSearch ? { searchOpenTasksMentioningAny } : {}),
    searchOpenTasksRecordingConversation: jest.fn(async () => []),
    searchOpenTasksMentioningSentMessages: jest.fn(async () => []),
    findTaskByExactTitleUpdatedSince: jest.fn(async () => null),
    commentOnTask: comment,
    createTask: jest.fn(async () => candidate),
  };
  const triageRepository: InboundTriageRepository = {
    runTriage: withDistinctiveNameExtraction(triage),
  };
  const processedStateRepository: InboundProcessedStateRepository = {
    isProcessed: async () => false,
    markProcessed: jest.fn(async () => undefined),
  };

  await new ProcessInboundMessagesUseCase({
    taskRepository,
    triageRepository,
    processedStateRepository,
    threadIdOfRfcMessageId: jest.fn(async () => null),
    sentMessagesOfThread: jest.fn(async () => []),
  }).execute({
    project,
    triageModel: 'claude-haiku-5-5',
    criteriaText: 'criteria',
    messages: [inbound],
    reserveNewTask: () => true,
  });

  return { comment, searchOpenTasksMentioningAny, triage };
};

describe('ProcessInboundMessagesUseCase dated notes identifier candidates', () => {
  it('excludes an undated task found only by an identifier in the body of dated notes', async () => {
    const candidate = task('101', 'Weekly sync follow-up');
    const { comment, triage } = await run({
      inbound: gmailMessage(
        "Notes: 'Weekly sync' 22 Dec 2026",
        'Talk room ID: 12345678\nPlease reply on the platform.',
      ),
      candidate,
      matchingTerm: '12345678',
      matchingOptions: {
        includeComments: true,
        includeInboundWrittenComments: true,
      },
    });

    expect(triage.mock.calls[0][0].prompt).not.toContain(candidate.issueUrl);
    expect(comment).not.toHaveBeenCalled();
  });

  it('excludes an undated task found only by the body identifier when dated notes have another subject identifier', async () => {
    const candidate = task('104', 'Weekly sync follow-up 87654321');
    const { comment, triage } = await run({
      inbound: gmailMessage(
        "Notes: 'Weekly sync' Talk room ID: 12345678 22 Dec 2026",
        'Talk room ID: 87654321\nPlease reply on the platform.',
      ),
      candidate,
      matchingTerm: '87654321',
      matchingOptions: {
        includeComments: true,
        includeInboundWrittenComments: true,
      },
    });

    expect(triage.mock.calls[0][0].prompt).not.toContain(candidate.issueUrl);
    expect(comment).not.toHaveBeenCalled();
  });

  it.each([
    {
      name: 'batched search with the body identifier',
      matchingTerm: '87654321',
      useBatchedSearch: true,
      expectedInPrompt: false,
      expectedComment: false,
      expectedBatchedSearch: true,
    },
    {
      name: 'batched search with the subject identifier',
      matchingTerm: '12345678',
      useBatchedSearch: true,
      expectedInPrompt: true,
      expectedComment: true,
      expectedBatchedSearch: true,
    },
    {
      name: 'fallback search with the subject identifier',
      matchingTerm: '12345678',
      useBatchedSearch: false,
      expectedInPrompt: true,
      expectedComment: true,
      expectedBatchedSearch: false,
    },
  ])(
    'applies the dated notes rule to an undated task found by the $name',
    async ({
      matchingTerm,
      useBatchedSearch,
      expectedInPrompt,
      expectedComment,
      expectedBatchedSearch,
    }) => {
      const candidate = task('105', `Weekly sync follow-up ${matchingTerm}`);
      const { comment, searchOpenTasksMentioningAny, triage } = await run({
        inbound: gmailMessage(
          "Notes: 'Weekly sync' Talk room ID: 12345678 22 Dec 2026",
          'Talk room ID: 87654321\nPlease reply on the platform.',
        ),
        candidate,
        matchingTerm,
        matchingOptions: {
          includeComments: true,
          includeInboundWrittenComments: true,
        },
        useBatchedSearch,
      });

      const prompt = triage.mock.calls[0][0].prompt;
      if (expectedInPrompt) {
        expect(prompt).toContain(candidate.issueUrl);
      } else {
        expect(prompt).not.toContain(candidate.issueUrl);
      }
      if (expectedComment) {
        expect(comment).toHaveBeenCalledWith(
          candidate.issueUrl,
          expect.any(String),
        );
      } else {
        expect(comment).not.toHaveBeenCalled();
      }
      if (expectedBatchedSearch) {
        expect(searchOpenTasksMentioningAny).toHaveBeenCalled();
      } else {
        expect(searchOpenTasksMentioningAny).not.toHaveBeenCalled();
      }
    },
  );

  it.each([
    {
      name: 'platform identifier in the subject',
      subject: "Notes: 'Weekly sync' Talk room ID: 12345678 22 Dec 2026",
      body: 'Please reply on the platform.',
      title: 'Weekly sync follow-up',
      matchingTerm: '12345678',
      matchingOptions: {
        includeComments: true,
        includeInboundWrittenComments: true,
      },
    },
    {
      name: 'tracker key in the subject',
      subject: "Notes: [ABC-12] 'Weekly sync' 22 Dec 2026",
      body: 'Please reply on the platform.',
      title: '[ABC-12] Weekly sync',
      matchingTerm: 'ABC-12',
      matchingOptions: { includeTitle: true },
    },
  ])(
    'keeps an undated task found by a $name as a triage candidate',
    async ({ subject, body, title, matchingTerm, matchingOptions }) => {
      const candidate = task('102', title);
      const { triage } = await run({
        inbound: gmailMessage(subject, body),
        candidate,
        matchingTerm,
        matchingOptions,
      });

      expect(triage.mock.calls[0][0].prompt).toContain(candidate.issueUrl);
    },
  );

  it('keeps an undated task found by an identifier in the body of a non-Notes dated message', async () => {
    const candidate = task('103', 'Weekly sync follow-up');
    const { triage } = await run({
      inbound: gmailMessage(
        'Re: Weekly sync 22 Dec 2026',
        'Talk room ID: 12345678\nPlease reply on the platform.',
      ),
      candidate,
      matchingTerm: '12345678',
      matchingOptions: {
        includeComments: true,
        includeInboundWrittenComments: true,
      },
    });

    expect(triage.mock.calls[0][0].prompt).toContain(candidate.issueUrl);
  });
});
