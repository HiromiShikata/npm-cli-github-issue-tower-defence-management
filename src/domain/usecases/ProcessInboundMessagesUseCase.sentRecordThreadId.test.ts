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
import { buildInboundSentRecordPartyPrompt } from '../services/inboundMessage/inboundSentRecordParty';
import { ProcessInboundMessagesUseCase } from './ProcessInboundMessagesUseCase';

type MentionedCandidateTask = CandidateTask & {
  mentionExcerpts: string[];
};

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

const inboundReply: InboundMessage = {
  messageId: 'message0000000003',
  channel: 'gmail',
  conversationId: 'thread0000000001',
  senderAddress: 'sender@example.com',
  sentAtIso: '2026-12-20T02:00:00Z',
  subject: 'Reply',
  body: 'Reply body',
  labelIds: [],
  isSentByMailbox: false,
  senderDisplayName: null,
};

const sentRecordTasks: MentionedCandidateTask[] = [
  {
    issueUrl: 'https://github.com/example/tasks/issues/1',
    title: 'Task A',
    mentionExcerpts: ['sent message context A'],
  },
  {
    issueUrl: 'https://github.com/example/tasks/issues/2',
    title: 'Task B',
    mentionExcerpts: ['sent message context B'],
  },
];

const conversationOnlySentRecordTask: MentionedCandidateTask = {
  issueUrl: 'https://github.com/example/tasks/issues/3',
  title: 'Task C',
  mentionExcerpts: ['context thread0000000001 context'],
};

it('records a reply on every task that sent or recorded the conversation 2.5 hours later', async () => {
  const searchOpenTasksMentioningSentMessages = jest.fn(
    async () => sentRecordTasks,
  );
  const searchOpenTasksMentioningConversationAfterSentMessages = jest.fn(
    async () => [sentRecordTasks[1], conversationOnlySentRecordTask],
  );
  const commentOnTask = jest.fn(
    async (_issueUrl: string, _body: string) => undefined,
  );
  const triage = jest.fn<
    Promise<InboundTriageRunResult>,
    [{ model: string; prompt: string }]
  >(async ({ prompt }) => {
    if (
      prompt.includes(
        'Decide whether each listed open task is a party of the inbound message conversation.',
      )
    ) {
      return {
        rawText: JSON.stringify({
          judgements: [
            ...[...sentRecordTasks, conversationOnlySentRecordTask].map(
              ({ issueUrl }) => ({ issueUrl, party: true }),
            ),
          ],
        }),
        inputTokens: 2,
        outputTokens: 2,
      };
    }
    return {
      rawText: JSON.stringify({
        judgements: [
          {
            messageId: inboundReply.messageId,
            category: 'record',
            candidateIssueUrl: null,
          },
        ],
      }),
      inputTokens: 1,
      outputTokens: 1,
    };
  });
  const taskRepository: InboundTaskRepository = {
    searchOpenTasksMentioning: jest.fn(async () => []),
    searchOpenTasksRecordingConversation: jest.fn(async () => []),
    searchOpenTasksMentioningSentMessages,
    searchOpenTasksMentioningConversationAfterSentMessages,
    findTaskByExactTitleUpdatedSince: jest.fn(async () => null),
    commentOnTask,
    createTask: jest.fn(async () => sentRecordTasks[0]),
  };
  const triageRepository: InboundTriageRepository = { runTriage: triage };
  const processedStateRepository: InboundProcessedStateRepository = {
    isProcessed: async () => false,
    markProcessed: jest.fn(async () => undefined),
  };
  const sentMessagesOfThread = jest.fn(async () => [
    { sentMessageId: 'message0000000001', sentAtIso: '2026-12-20T00:00:00Z' },
    { sentMessageId: 'message0000000002', sentAtIso: '2026-12-20T01:00:00Z' },
  ]);

  await new ProcessInboundMessagesUseCase({
    taskRepository,
    triageRepository,
    processedStateRepository,
    threadIdOfRfcMessageId: jest.fn(async () => null),
    sentMessagesOfThread,
    skippedMessageLog: { append: jest.fn(async () => undefined) },
  }).execute({
    project,
    triageModel: 'claude-haiku-5-5',
    criteriaText: 'criteria',
    messages: [inboundReply],
    reserveNewTask: () => true,
  });

  expect(sentMessagesOfThread).toHaveBeenCalledWith(
    inboundReply.conversationId,
  );
  expect(searchOpenTasksMentioningSentMessages).toHaveBeenCalledWith(project, [
    { sentMessageId: 'message0000000001', sentAtIso: '2026-12-20T00:00:00Z' },
    { sentMessageId: 'message0000000002', sentAtIso: '2026-12-20T01:00:00Z' },
  ]);
  expect(
    searchOpenTasksMentioningConversationAfterSentMessages,
  ).toHaveBeenCalledWith(project, inboundReply.conversationId, [
    { sentMessageId: 'message0000000001', sentAtIso: '2026-12-20T00:00:00Z' },
    { sentMessageId: 'message0000000002', sentAtIso: '2026-12-20T01:00:00Z' },
  ]);
  expect(commentOnTask).toHaveBeenCalledWith(
    sentRecordTasks[0].issueUrl,
    expect.any(String),
  );
  expect(commentOnTask).toHaveBeenCalledWith(
    sentRecordTasks[1].issueUrl,
    expect.any(String),
  );
  expect(commentOnTask).toHaveBeenCalledWith(
    conversationOnlySentRecordTask.issueUrl,
    expect.any(String),
  );
  expect(commentOnTask).toHaveBeenCalledTimes(3);
  expect(commentOnTask.mock.calls.map(([issueUrl]) => issueUrl)).toEqual([
    sentRecordTasks[0].issueUrl,
    sentRecordTasks[1].issueUrl,
    conversationOnlySentRecordTask.issueUrl,
  ]);
});
type Scenario = {
  result: Awaited<ReturnType<ProcessInboundMessagesUseCase['execute']>>;
  commentOnTask: jest.Mock;
  markProcessed: jest.Mock;
  triage: jest.MockedFunction<InboundTriageRepository['runTriage']>;
  mainTriagePrompt: string | undefined;
};

const runScenario = async ({
  conversationTask = conversationOnlySentRecordTask,
  sentTasks = sentRecordTasks,
  destinationIssueUrl = null,
  triageImplementation,
}: {
  conversationTask?: MentionedCandidateTask;
  sentTasks?: MentionedCandidateTask[];
  destinationIssueUrl?: string | null;
  triageImplementation?: (prompt: string) => Promise<InboundTriageRunResult>;
} = {}): Promise<Scenario> => {
  const commentOnTask = jest.fn(
    async (_issueUrl: string, _body: string) => undefined,
  );
  const triage = jest.fn<
    Promise<InboundTriageRunResult>,
    [{ model: string; prompt: string }]
  >(async ({ prompt }) => {
    if (triageImplementation !== undefined) return triageImplementation(prompt);
    if (prompt.includes('Decide whether each listed open task')) {
      return {
        rawText: JSON.stringify({
          judgements: [...sentTasks, conversationTask].map(({ issueUrl }) => ({
            issueUrl,
            party: true,
          })),
        }),
        inputTokens: 2,
        outputTokens: 2,
      };
    }
    return {
      rawText: JSON.stringify({
        judgements: [
          {
            messageId: inboundReply.messageId,
            category: 'record',
            candidateIssueUrl: destinationIssueUrl,
          },
        ],
      }),
      inputTokens: 1,
      outputTokens: 1,
    };
  });
  const taskRepository: InboundTaskRepository = {
    searchOpenTasksMentioning: jest.fn(async () => []),
    searchOpenTasksRecordingConversation: jest.fn(async () => []),
    searchOpenTasksMentioningSentMessages: jest.fn(async () => sentTasks),
    searchOpenTasksMentioningConversationAfterSentMessages: jest.fn(
      async () => [sentTasks[1] ?? sentTasks[0], conversationTask],
    ),
    findTaskByExactTitleUpdatedSince: jest.fn(async () => null),
    commentOnTask,
    createTask: jest.fn(async () => sentRecordTasks[0]),
  };
  const markProcessed = jest.fn(async () => undefined);
  const processedStateRepository: InboundProcessedStateRepository = {
    isProcessed: async () => false,
    markProcessed,
  };
  const result = await new ProcessInboundMessagesUseCase({
    taskRepository,
    triageRepository: { runTriage: triage },
    processedStateRepository,
    threadIdOfRfcMessageId: jest.fn(async () => null),
    sentMessagesOfThread: jest.fn(async () => [
      { sentMessageId: 'message0000000001', sentAtIso: '2026-12-20T00:00:00Z' },
      { sentMessageId: 'message0000000002', sentAtIso: '2026-12-20T01:00:00Z' },
    ]),
    skippedMessageLog: { append: jest.fn(async () => undefined) },
  }).execute({
    project,
    triageModel: 'claude-haiku-5-5',
    criteriaText: 'criteria',
    messages: [inboundReply],
    reserveNewTask: () => true,
  });
  return {
    result,
    commentOnTask,
    markProcessed,
    triage,
    mainTriagePrompt: triage.mock.calls.find(
      ([call]) =>
        call.prompt !==
        buildInboundSentRecordPartyPrompt(inboundReply, [
          ...sentTasks,
          conversationTask,
        ]),
    )?.[0].prompt,
  };
};

it('records a reply on every task that sent or recorded the conversation 2.5 hours later', async () => {
  const scenario = await runScenario();

  expect(
    scenario.commentOnTask.mock.calls.map(
      ([issueUrl]: [string, string]) => issueUrl,
    ),
  ).toEqual([
    sentRecordTasks[0].issueUrl,
    sentRecordTasks[1].issueUrl,
    conversationOnlySentRecordTask.issueUrl,
  ]);
  expect(scenario.commentOnTask).toHaveBeenCalledTimes(3);
  expect(
    scenario.triage.mock.calls.filter(
      ([call]) =>
        call.prompt ===
        buildInboundSentRecordPartyPrompt(inboundReply, [
          ...sentRecordTasks,
          conversationOnlySentRecordTask,
        ]),
    ),
  ).toHaveLength(1);
});

it.each([
  { party: false, expectedComment: false },
  { party: true, expectedComment: true },
])(
  'posts a record comment on a thread-id-only task only when judged party=$party',
  async ({ party, expectedComment }) => {
    const scenario = await runScenario({
      triageImplementation: async (prompt) =>
        prompt ===
        buildInboundSentRecordPartyPrompt(inboundReply, [
          ...sentRecordTasks,
          conversationOnlySentRecordTask,
        ])
          ? {
              rawText: JSON.stringify({
                judgements: [
                  ...sentRecordTasks.map(({ issueUrl }) => ({
                    issueUrl,
                    party: true,
                  })),
                  { issueUrl: conversationOnlySentRecordTask.issueUrl, party },
                ],
              }),
              inputTokens: 2,
              outputTokens: 2,
            }
          : {
              rawText: JSON.stringify({
                judgements: [
                  {
                    messageId: inboundReply.messageId,
                    category: 'record',
                    candidateIssueUrl: null,
                  },
                ],
              }),
              inputTokens: 1,
              outputTokens: 1,
            },
    });

    expect(
      scenario.commentOnTask.mock.calls.some(
        ([issueUrl]) => issueUrl === conversationOnlySentRecordTask.issueUrl,
      ),
    ).toBe(expectedComment);
  },
);

it.each([
  { party: false, expectedComment: false },
  { party: true, expectedComment: true },
])(
  'party-checks a thread-id-only task with empty excerpts when party=$party',
  async ({ party, expectedComment }) => {
    const threadIdOnlyTaskWithEmptyExcerpts: MentionedCandidateTask = {
      ...conversationOnlySentRecordTask,
      mentionExcerpts: [],
    };
    const scenario = await runScenario({
      conversationTask: threadIdOnlyTaskWithEmptyExcerpts,
      triageImplementation: async (prompt) =>
        prompt ===
        buildInboundSentRecordPartyPrompt(inboundReply, [
          ...sentRecordTasks,
          threadIdOnlyTaskWithEmptyExcerpts,
        ])
          ? {
              rawText: JSON.stringify({
                judgements: [
                  ...sentRecordTasks.map(({ issueUrl }) => ({
                    issueUrl,
                    party: true,
                  })),
                  {
                    issueUrl: threadIdOnlyTaskWithEmptyExcerpts.issueUrl,
                    party,
                  },
                ],
              }),
              inputTokens: 2,
              outputTokens: 2,
            }
          : {
              rawText: JSON.stringify({
                judgements: [
                  {
                    messageId: inboundReply.messageId,
                    category: 'record',
                    candidateIssueUrl: null,
                  },
                ],
              }),
              inputTokens: 1,
              outputTokens: 1,
            },
    });

    expect(
      scenario.triage.mock.calls.filter(
        ([call]) =>
          call.prompt ===
          buildInboundSentRecordPartyPrompt(inboundReply, [
            ...sentRecordTasks,
            threadIdOnlyTaskWithEmptyExcerpts,
          ]),
      ),
    ).toHaveLength(1);
    expect(
      scenario.commentOnTask.mock.calls.some(
        ([issueUrl]) => issueUrl === threadIdOnlyTaskWithEmptyExcerpts.issueUrl,
      ),
    ).toBe(expectedComment);
  },
);

it('leaves the message unprocessed and reports failure when the party check throws', async () => {
  const scenario = await runScenario({
    triageImplementation: async (prompt) => {
      if (
        prompt ===
        buildInboundSentRecordPartyPrompt(inboundReply, [
          ...sentRecordTasks,
          conversationOnlySentRecordTask,
        ])
      )
        throw new Error('party check failed');
      return {
        rawText: JSON.stringify({ judgements: [] }),
        inputTokens: 1,
        outputTokens: 1,
      };
    },
  });

  expect(scenario.result.outcomes).toEqual([
    {
      messageKey: `gmail:${inboundReply.messageId}`,
      outcome: 'failed',
      reason: 'party check failed',
    },
  ]);
  expect(scenario.commentOnTask).not.toHaveBeenCalled();
  expect(scenario.markProcessed).not.toHaveBeenCalled();
});

it.each([
  { party: false, expectedComment: false },
  { party: true, expectedComment: true },
])(
  'party-checks a task found by sent-message-id mention when party=$party',
  async ({ party, expectedComment }) => {
    const sentMessageOnlyTask: MentionedCandidateTask = {
      issueUrl: 'https://github.com/example/tasks/issues/4',
      title: 'Task D',
      mentionExcerpts: ['sent message context D'],
    };
    const scenario = await runScenario({
      sentTasks: [sentMessageOnlyTask],
      triageImplementation: async (prompt) =>
        prompt ===
        buildInboundSentRecordPartyPrompt(inboundReply, [
          sentMessageOnlyTask,
          conversationOnlySentRecordTask,
        ])
          ? {
              rawText: JSON.stringify({
                judgements: [
                  { issueUrl: sentMessageOnlyTask.issueUrl, party },
                  {
                    issueUrl: conversationOnlySentRecordTask.issueUrl,
                    party: true,
                  },
                ],
              }),
              inputTokens: 2,
              outputTokens: 2,
            }
          : {
              rawText: JSON.stringify({
                judgements: [
                  {
                    messageId: inboundReply.messageId,
                    category: 'record',
                    candidateIssueUrl: null,
                  },
                ],
              }),
              inputTokens: 1,
              outputTokens: 1,
            },
    });

    expect(
      scenario.commentOnTask.mock.calls.some(
        ([issueUrl]) => issueUrl === sentMessageOnlyTask.issueUrl,
      ),
    ).toBe(expectedComment);
    expect(
      scenario.triage.mock.calls.filter(
        ([call]) =>
          call.prompt ===
          buildInboundSentRecordPartyPrompt(inboundReply, [
            sentMessageOnlyTask,
            conversationOnlySentRecordTask,
          ]),
      ),
    ).toHaveLength(1);
  },
);

it('records the chosen destination even when its sent-message party judgement is false', async () => {
  const sentMessageOnlyTask: MentionedCandidateTask = {
    issueUrl: 'https://github.com/example/tasks/issues/4',
    title: 'Task D',
    mentionExcerpts: ['sent message context D'],
  };
  const scenario = await runScenario({
    sentTasks: [sentMessageOnlyTask],
    destinationIssueUrl: sentMessageOnlyTask.issueUrl,
    triageImplementation: async (prompt) =>
      prompt ===
      buildInboundSentRecordPartyPrompt(inboundReply, [
        sentMessageOnlyTask,
        conversationOnlySentRecordTask,
      ])
        ? {
            rawText: JSON.stringify({
              judgements: [
                { issueUrl: sentMessageOnlyTask.issueUrl, party: false },
                {
                  issueUrl: conversationOnlySentRecordTask.issueUrl,
                  party: true,
                },
              ],
            }),
            inputTokens: 2,
            outputTokens: 2,
          }
        : {
            rawText: JSON.stringify({
              judgements: [
                {
                  messageId: inboundReply.messageId,
                  category: 'record',
                  candidateIssueUrl: sentMessageOnlyTask.issueUrl,
                },
              ],
            }),
            inputTokens: 1,
            outputTokens: 1,
          },
  });

  expect(scenario.commentOnTask).toHaveBeenCalledWith(
    sentMessageOnlyTask.issueUrl,
    expect.any(String),
  );
  expect(
    scenario.triage.mock.calls.filter(
      ([call]) =>
        call.prompt ===
        buildInboundSentRecordPartyPrompt(inboundReply, [
          sentMessageOnlyTask,
          conversationOnlySentRecordTask,
        ]),
    ),
  ).toHaveLength(1);
});

it('keeps the thread-id-only task in the main triage candidate list', async () => {
  const scenario = await runScenario();

  expect(scenario.mainTriagePrompt).toContain(
    conversationOnlySentRecordTask.issueUrl,
  );
});
