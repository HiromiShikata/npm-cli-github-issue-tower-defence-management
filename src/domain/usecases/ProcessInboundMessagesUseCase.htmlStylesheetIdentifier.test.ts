import { gmailMessageToInboundMessage } from '../services/inboundMessage/inboundGmailMessage';
import type {
  CandidateTask,
  InboundMessage,
} from '../entities/inboundMessage/InboundMessage';
import type { InboundIngestProjectConfig } from '../entities/inboundMessage/InboundIngestConfig';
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

const unrelatedColourTask: CandidateTask = {
  issueUrl: 'https://github.com/o/r/issues/102',
  title: 'UI colour reference',
};
const digestTask: CandidateTask = {
  issueUrl: 'https://github.com/o/r/issues/104',
  title: 'Inbound digest',
};
const transactionTask: CandidateTask = {
  issueUrl: 'https://github.com/o/r/issues/103',
  title: 'Transaction follow-up',
};

const inboundFormReply = (): InboundMessage =>
  gmailMessageToInboundMessage({
    id: 'html-form-reply',
    threadId: 'thread-html-form-reply',
    internalDate: '1734048000000',
    labelIds: ['INBOX'],
    payload: {
      mimeType: 'text/html',
      body: {
        data: Buffer.from(
          '<style>.button { color: #525252; background: #e27730 }</style><!-- hidden -->' +
            '<p>Thank you for submitting the web form.</p><script>hidden()</script>',
        ).toString('base64url'),
      },
    },
  });

const inboundPlainTextWithoutCandidates = (): InboundMessage =>
  gmailMessageToInboundMessage({
    id: 'plain-text-without-candidates',
    threadId: 'thread-plain-text-without-candidates',
    internalDate: '1734048000000',
    labelIds: ['INBOX'],
    payload: {
      mimeType: 'text/plain',
      body: {
        data: Buffer.from('No candidate task is mentioned.').toString(
          'base64url',
        ),
      },
    },
  });

const runWithTriageCategory = async (
  category: 'record' | 'ignore',
  options: {
    inbound?: InboundMessage;
    candidateIssueUrl?: string | null;
    search?: jest.Mock;
  } = {},
): Promise<{
  comment: jest.Mock;
  triage: jest.Mock;
  triagePrompt: string;
  result: Awaited<ReturnType<ProcessInboundMessagesUseCase['execute']>>;
}> => {
  const inbound = options.inbound ?? inboundFormReply();
  const search =
    options.search ??
    jest.fn(
      async (
        _repository: { taskRepository: string; projectUrl: string },
        term: string,
      ) =>
        term === '525252' || term === 'e27730' ? [unrelatedColourTask] : [],
    );
  const comment = jest.fn(async () => undefined);
  let triagePrompt = '';
  const triage = jest.fn(async (request: { model: string; prompt: string }) => {
    triagePrompt = request.prompt;
    return {
      rawText: JSON.stringify({
        judgements: [
          {
            messageId: inbound.messageId,
            category,
            ...(category === 'record'
              ? { candidateIssueUrl: options.candidateIssueUrl ?? null }
              : {}),
          },
        ],
      }),
      inputTokens: 1,
      outputTokens: 1,
    };
  });
  const taskRepository: InboundTaskRepository = {
    searchOpenTasksMentioning: search,
    searchOpenTasksRecordingConversation: jest.fn(async () => []),
    searchOpenTasksMentioningSentMessages: jest.fn(async () => []),
    findTaskByExactTitleUpdatedSince: jest.fn(async () => null),
    commentOnTask: comment,
    createTask: jest.fn(async () => digestTask),
  };
  const triageRepository: InboundTriageRepository = { runTriage: triage };
  const processedStateRepository: InboundProcessedStateRepository = {
    isProcessed: async () => false,
    markProcessed: jest.fn(async () => undefined),
  };
  const result = await new ProcessInboundMessagesUseCase({
    taskRepository,
    triageRepository,
    processedStateRepository,
    sentMessagesOfThread: jest.fn(async () => []),
    threadIdOfRfcMessageId: jest.fn(async () => null),
    skippedMessageLog: { append: jest.fn(async () => undefined) },
  }).execute({
    project,
    triageModel: 'claude-haiku-5-5',
    criteriaText: 'criteria',
    messages: [inbound],
    reserveNewTask: () => true,
  });
  return { comment, triage, triagePrompt, result };
};

describe('ProcessInboundMessagesUseCase HTML stylesheet identifiers', () => {
  it.each([
    ['record with no destination', 'record', 'ignored'],
    ['ignore', 'ignore', 'ignored'],
  ] as const)(
    'does not record a stylesheet colour for triage %s',
    async (_name, category, outcome) => {
      const { comment, triagePrompt, result } =
        await runWithTriageCategory(category);

      expect(comment).not.toHaveBeenCalledWith(
        unrelatedColourTask.issueUrl,
        expect.any(String),
      );
      expect(result.outcomes[0]?.outcome).toBe(outcome);
      expect(typeof result.outcomes[0]?.messageKey).toBe('string');
      expect(triagePrompt).toContain('Thank you for submitting the web form.');
      expect(triagePrompt).not.toContain('#525252');
      expect(triagePrompt).not.toContain('hidden()');
      expect(triagePrompt).not.toContain('hidden -->');
    },
  );

  it('records plain text with no destination without commenting on unrelated tasks', async () => {
    const { comment, result } = await runWithTriageCategory('record', {
      inbound: inboundPlainTextWithoutCandidates(),
    });

    expect(comment).not.toHaveBeenCalledWith(
      unrelatedColourTask.issueUrl,
      expect.any(String),
    );
    expect(result.outcomes[0]?.outcome).toBe('ignored');
  });

  it('routes a real labelled transaction number to the task holding it', async () => {
    const search = jest.fn(
      async (
        _repository: { taskRepository: string; projectUrl: string },
        term: string,
      ) => (term === '98765432' ? [transactionTask] : []),
    );
    const inbound = gmailMessageToInboundMessage({
      id: 'html-transaction',
      threadId: 'thread-html-transaction',
      internalDate: '1734048000000',
      payload: {
        mimeType: 'text/html',
        body: {
          data: Buffer.from('<p>取引番号 98765432</p>').toString('base64url'),
        },
      },
    });

    const { comment, result } = await runWithTriageCategory('record', {
      inbound,
      candidateIssueUrl: transactionTask.issueUrl,
      search,
    });

    expect(search).toHaveBeenCalledWith(project, '98765432', {
      includeComments: true,
      includeInboundWrittenComments: true,
    });
    expect(comment).toHaveBeenCalledWith(
      transactionTask.issueUrl,
      expect.any(String),
    );
    expect(result.outcomes[0]?.outcome).toBe('threadMatchedNotWoken');
  });
});
