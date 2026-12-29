import type {
  CandidateTask,
  InboundMessage,
} from '../entities/inboundMessage/InboundMessage';
import type { InboundIngestProjectConfig } from '../entities/inboundMessage/InboundIngestConfig';
import type { InboundIssueStatusRepository } from './adapter-interfaces/InboundIssueStatusRepository';
import type { InboundTaskRepository } from './adapter-interfaces/InboundTaskRepository';
import { inboundRuleFixTaskTitleOf } from '../services/inboundMessage/inboundOpusCheck';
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

const threadId = 'thread-m1';
const ruleFixBody = `messageId: ${threadId}\nHaiku category: record\nCorrect category: action`;

const ruleFixTaskWithTitle = (title: string): CandidateTask => ({
  issueUrl: 'https://github.com/o/r/issues/38942',
  title,
  body: ruleFixBody,
});

const ordinaryThreadTask: CandidateTask = {
  issueUrl: 'https://github.com/o/r/issues/38943',
  title: '取引先の請求書を確認する',
  body: 'Thread record',
};

const messageWith = (overrides: Partial<InboundMessage>): InboundMessage => ({
  messageId: 'm1',
  channel: 'gmail',
  conversationId: threadId,
  senderAddress: 'sender@example.com',
  senderDisplayName: null,
  sentAtIso: '2026-12-26T07:58:48Z',
  subject: 'Synthetic notice',
  body: 'Login code 135790',
  labelIds: [],
  isSentByMailbox: false,
  threadHeaders: 'replyHeader',
  ...overrides,
});

const run = (
  tasks: CandidateTask[],
  message: InboundMessage,
  judgedIssueUrl: string,
) => {
  const comment = jest.fn(async (_url: string, _body: string) => undefined);
  const prompts: string[] = [];
  const issueStatusRepository: InboundIssueStatusRepository = {
    readIssueStatus: jest.fn(async () => ({
      status: 'Todo by human',
      isClosed: false,
    })),
    updateIssueStatus: jest.fn(async () => undefined),
  };
  const taskRepository: InboundTaskRepository = {
    searchOpenTasksMentioning: jest.fn(async () => tasks),
    searchOpenTasksMentioningAny: jest.fn(async () => tasks),
    searchOpenTasksRecordingConversation: jest.fn(async () => tasks),
    searchOpenTasksMentioningSentMessages: jest.fn(async () => tasks),
    findTaskByExactTitleUpdatedSince: jest.fn(async () => null),
    commentOnTask: comment,
    createTask: jest.fn(async () => ({
      issueUrl: 'https://github.com/o/r/issues/9',
      title: 'created',
    })),
  };
  const useCase = new ProcessInboundMessagesUseCase({
    sentMessagesOfThread: jest.fn(async () => [
      { sentMessageId: 'sent-1', sentAtIso: '2026-12-25T00:00:00Z' },
    ]),
    triageRepository: {
      runTriage: jest.fn(async (input: { model: string; prompt: string }) => {
        prompts.push(input.prompt);
        return {
          rawText: JSON.stringify({
            judgements: [
              {
                messageId: 'm1',
                category: 'action',
                candidateIssueUrl: judgedIssueUrl,
              },
            ],
          }),
          inputTokens: 1,
          outputTokens: 1,
        };
      }),
    },
    taskRepository,
    processedStateRepository: {
      isProcessed: async () => false,
      markProcessed: async () => undefined,
    },
    threadIdOfRfcMessageId: jest.fn(async () => null),
    issueStatusRepository,
  });
  return useCase
    .execute({
      project,
      triageModel: 'claude-haiku-5-5',
      criteriaText: 'criteria',
      messages: [message],
      reserveNewTask: () => true,
    })
    .then((result) => ({ outcomes: result.outcomes, comment, prompts }));
};

describe('ProcessInboundMessagesUseCase never routes to a rule-fix task', () => {
  const generatedTitle = inboundRuleFixTaskTitleOf('2026-12-26T07:58:48.000Z');
  it.each([
    { label: 'the generated title', title: generatedTitle },
    {
      label: 'the generated title with an appended suffix',
      title: `${generatedTitle}: 取引先の認証コードの判定`,
    },
  ])(
    'does not wake or offer a rule-fix task recording the thread ($label)',
    async ({ title }) => {
      const ruleFixTask = ruleFixTaskWithTitle(title);
      const { outcomes, comment, prompts } = await run(
        [ruleFixTask],
        messageWith({}),
        ruleFixTask.issueUrl,
      );
      expect(comment).not.toHaveBeenCalledWith(
        ruleFixTask.issueUrl,
        expect.anything(),
      );
      expect(outcomes.map((outcome) => outcome.outcome)).not.toContain(
        'threadMatchedWoken',
      );
      for (const prompt of prompts)
        expect(prompt).not.toContain(ruleFixTask.issueUrl);
    },
  );

  it('routes the same message as if the rule-fix task did not exist', async () => {
    const ruleFixTask = ruleFixTaskWithTitle(generatedTitle);
    const withRuleFix = await run(
      [ruleFixTask, ordinaryThreadTask],
      messageWith({}),
      ordinaryThreadTask.issueUrl,
    );
    const withoutRuleFix = await run(
      [ordinaryThreadTask],
      messageWith({}),
      ordinaryThreadTask.issueUrl,
    );
    expect(withRuleFix.outcomes).toEqual(withoutRuleFix.outcomes);
    expect(withRuleFix.comment.mock.calls).toEqual(
      withoutRuleFix.comment.mock.calls,
    );
    expect(withRuleFix.prompts).toEqual(withoutRuleFix.prompts);
  });

  it('still wakes an ordinary thread task recording the same thread (control)', async () => {
    const { outcomes, comment, prompts } = await run(
      [ordinaryThreadTask],
      messageWith({}),
      ordinaryThreadTask.issueUrl,
    );
    expect(comment).toHaveBeenCalledWith(
      ordinaryThreadTask.issueUrl,
      expect.anything(),
    );
    expect(outcomes[0]).toEqual(
      expect.objectContaining({
        outcome: 'threadMatchedWoken',
        issueUrl: ordinaryThreadTask.issueUrl,
      }),
    );
    expect(
      prompts.some((prompt) => prompt.includes(ordinaryThreadTask.issueUrl)),
    ).toBe(true);
  });
});
