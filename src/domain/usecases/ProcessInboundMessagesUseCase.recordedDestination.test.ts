import type {
  CandidateTask,
  InboundMessage,
} from '../entities/inboundMessage/InboundMessage';
import type { InboundIssueStatusRepository } from './adapter-interfaces/InboundIssueStatusRepository';
import type { InboundProcessedStateRepository } from './adapter-interfaces/InboundProcessedStateRepository';
import type { InboundTaskRepository } from './adapter-interfaces/InboundTaskRepository';
import type { InboundTriageRepository } from './adapter-interfaces/InboundTriageRepository';
import { ProcessInboundMessagesUseCase } from './ProcessInboundMessagesUseCase';
import { inboundOwnerReplyMarkerOf } from '../services/inboundMessage/inboundOwnerReplyTask';
import { inboundTaskCommentBodyOf } from '../services/inboundMessage/inboundTaskComment';
import { buildInboundDistinctiveNamesPrompt } from '../services/inboundMessage/inboundDistinctiveNames';

const project = {
  projectCode: 'example',
  taskRepository: 'example-owner/example-tasks',
  projectUrl: 'https://github.com/users/example-owner/projects/7',
  criteriaFilePath: '/unused',
  skipLabelIds: [],
  newTaskLabelNames: [],
  newTaskLabelRules: [],
  maxNewTasksPer10Minutes: 5,
};

const phoneMessage: InboundMessage = {
  messageId: 'partial-phone-record-1',
  channel: 'gmail',
  conversationId: 'phone-thread-1',
  senderAddress: 'notifications@example.test',
  senderDisplayName: null,
  sentAtIso: '2026-12-28T00:00:00Z',
  subject: '(09000000001)さんから着信',
  body: '(09000000001)さんから着信がありました。',
  labelIds: [],
  isSentByMailbox: false,
};

const ownerMessage: InboundMessage = {
  messageId: 'partial-owner-record-1',
  channel: 'gmail',
  conversationId: 'owner-thread-1',
  senderAddress: 'sender@example.test',
  senderDisplayName: null,
  sentAtIso: '2026-12-28T00:00:00Z',
  subject: 'Owner follow-up',
  body: 'Owner follow-up body',
  labelIds: [],
  isSentByMailbox: false,
};

const phoneTasks: CandidateTask[] = [
  {
    issueUrl: 'https://github.com/example-owner/example-tasks/issues/10',
    title: 'First phone destination',
  },
  {
    issueUrl: 'https://github.com/example-owner/example-tasks/issues/11',
    title: 'Second phone destination',
  },
];

const ownerHeldTask: CandidateTask = {
  issueUrl: 'https://github.com/example-owner/example-tasks/issues/20',
  title: 'Owner-held task',
};
const ownerReplyTask: CandidateTask = {
  issueUrl: 'https://github.com/example-owner/example-tasks/issues/21',
  title: 'Existing owner reply task',
  summary: inboundOwnerReplyMarkerOf('owner-thread-1'),
};

type DestinationScenario = {
  name: string;
  message: InboundMessage;
  firstDestination: CandidateTask;
  laterDestination: CandidateTask;
  build: (commentOnTask: jest.Mock) => ProcessInboundMessagesUseCase;
};

const scenarios: DestinationScenario[] = [
  {
    name: 'phone-record destinations',
    message: phoneMessage,
    firstDestination: phoneTasks[0],
    laterDestination: phoneTasks[1],
    build: (commentOnTask) => {
      const triageRepository: InboundTriageRepository = {
        runTriage: jest.fn(async () => ({
          rawText: JSON.stringify({
            judgements: [
              {
                messageId: phoneMessage.messageId,
                category: 'record',
                candidateIssueUrl: null,
              },
            ],
          }),
          inputTokens: 1,
          outputTokens: 1,
        })),
      };
      const taskRepository: InboundTaskRepository = {
        searchOpenTasksMentioning: jest.fn(async () => phoneTasks),
        searchOpenTasksRecordingConversation: jest.fn(async () => []),
        findTaskByExactTitleUpdatedSince: jest.fn(async () => null),
        commentOnTask,
        createTask: jest.fn(async () => phoneTasks[0]),
      };
      const processedStateRepository: InboundProcessedStateRepository = {
        isProcessed: jest.fn(async () => false),
        markProcessed: jest.fn(async () => undefined),
      };
      return new ProcessInboundMessagesUseCase({
        taskRepository,
        triageRepository,
        processedStateRepository,
        threadIdOfRfcMessageId: jest.fn(async () => null),
      });
    },
  },
  {
    name: 'owner-held two-comment routing',
    message: ownerMessage,
    firstDestination: ownerReplyTask,
    laterDestination: ownerHeldTask,
    build: (commentOnTask) => {
      const triageRepository: InboundTriageRepository = {
        runTriage: jest.fn(async () => ({
          rawText: JSON.stringify({
            judgements: [
              {
                messageId: ownerMessage.messageId,
                category: 'action',
                candidateIssueUrl: ownerHeldTask.issueUrl,
              },
            ],
          }),
          inputTokens: 1,
          outputTokens: 1,
        })),
      };
      const taskRepository: InboundTaskRepository = {
        searchOpenTasksMentioning: jest.fn(async (_scope, text) =>
          text.includes('inbound-owner-reply-thread') ? [ownerReplyTask] : [],
        ),
        searchOpenTasksRecordingConversation: jest.fn(async () => [
          ownerHeldTask,
        ]),
        findTaskByExactTitleUpdatedSince: jest.fn(async () => null),
        commentOnTask,
        createTask: jest.fn(async () => ownerReplyTask),
      };
      const processedStateRepository: InboundProcessedStateRepository = {
        isProcessed: jest.fn(async () => false),
        markProcessed: jest.fn(async () => undefined),
      };
      const issueStatusRepository: InboundIssueStatusRepository = {
        readIssueStatus: jest.fn(async () => ({
          status: 'Todo by human',
          isClosed: false,
        })),
        updateIssueStatus: jest.fn(async () => undefined),
      };
      return new ProcessInboundMessagesUseCase({
        taskRepository,
        triageRepository,
        processedStateRepository,
        threadIdOfRfcMessageId: jest.fn(async () => null),
        issueStatusRepository,
        ownerReplyTask: { bodyNote: 'Example owner reply note' },
      });
    },
  },
];

describe('ProcessInboundMessagesUseCase recorded destinations', () => {
  it.each(scenarios)(
    'does not repeat a destination already written when the later destination fails: $name',
    async ({ message, firstDestination, laterDestination, build }) => {
      let failLaterDestination = true;
      const commentOnTask = jest.fn(async (issueUrl: string) => {
        if (issueUrl === laterDestination.issueUrl && failLaterDestination) {
          failLaterDestination = false;
          throw new Error('later destination failed');
        }
      });
      const useCase = build(commentOnTask);
      const input = {
        project,
        triageModel: 'triage-model',
        criteriaText: 'criteria',
        messages: [message],
        reserveNewTask: () => true,
      };

      const firstResult = await useCase.execute(input);
      expect(firstResult.outcomes).toContainEqual(
        expect.objectContaining({
          messageKey: `gmail:${message.messageId}`,
          outcome: 'failed',
        }),
      );

      await useCase.execute(input);

      expect(
        commentOnTask.mock.calls.filter(
          ([issueUrl]) => issueUrl === firstDestination.issueUrl,
        ),
      ).toHaveLength(1);
      expect(
        commentOnTask.mock.calls.filter(
          ([issueUrl]) => issueUrl === laterDestination.issueUrl,
        ),
      ).toHaveLength(2);
    },
  );

  it('rejects when markProcessed fails on the sent-record retry path', async () => {
    const message: InboundMessage = {
      messageId: 'sent-record-mark-failure-1',
      channel: 'gmail',
      conversationId: 'sent-record-thread-1',
      senderAddress: 'sender@example.test',
      senderDisplayName: null,
      sentAtIso: '2026-12-28T01:00:00Z',
      subject: 'Sent record retry',
      body: 'Sent record retry body',
      labelIds: [],
      isSentByMailbox: false,
    };
    const messageKey = `gmail:${message.messageId}`;
    const sentRecordTask: CandidateTask = {
      issueUrl: 'https://github.com/example-owner/example-tasks/issues/30',
      title: 'Sent record destination',
    };
    const processedMarkers = new Set([`inbound-body-done:${messageKey}`]);
    const markProcessed = jest.fn(async () => {
      throw new Error('processed state write failed');
    });
    const commentOnTask = jest.fn(async () => undefined);
    const taskRepository: InboundTaskRepository = {
      searchOpenTasksMentioning: jest.fn(async () => []),
      searchOpenTasksRecordingConversation: jest.fn(async () => []),
      searchOpenTasksMentioningSentMessages: jest.fn(async () => [
        sentRecordTask,
      ]),
      findTaskByExactTitleUpdatedSince: jest.fn(async () => null),
      commentOnTask,
      createTask: jest.fn(async () => sentRecordTask),
    };
    const useCase = new ProcessInboundMessagesUseCase({
      taskRepository,
      triageRepository: {
        runTriage: jest.fn(async () => {
          throw new Error('triage must not run on sent-record retry');
        }),
      },
      processedStateRepository: {
        isProcessed: jest.fn(async (key: string) => processedMarkers.has(key)),
        markProcessed,
      },
      threadIdOfRfcMessageId: jest.fn(async () => null),
      sentMessagesOfThread: jest.fn(async () => [
        {
          sentMessageId: 'sent-record-message-1',
          sentAtIso: '2026-12-28T00:59:00Z',
        },
      ]),
    });

    await expect(
      useCase.execute({
        project,
        triageModel: 'triage-model',
        criteriaText: 'criteria',
        messages: [message],
        reserveNewTask: () => true,
      }),
    ).rejects.toThrow('processed state write failed');
    expect(commentOnTask).toHaveBeenCalledWith(
      sentRecordTask.issueUrl,
      expect.any(String),
    );
    expect(markProcessed).toHaveBeenCalledWith([messageKey]);
  });

  it('does not repeat a comment after the destination marker write is rejected', async () => {
    const destination = phoneTasks[0];
    const markerKey = `inbound-body-commented:gmail:${phoneMessage.messageId}:${destination.issueUrl}`;
    let markerWriteFailed = false;
    const markProcessed = jest.fn(async (keys: string[]) => {
      if (keys.includes(markerKey) && !markerWriteFailed) {
        markerWriteFailed = true;
        throw new Error('destination marker write failed');
      }
    });
    const commentOnTask = jest.fn(async () => undefined);
    const taskRepository: InboundTaskRepository = {
      searchOpenTasksMentioning: jest.fn(async () => [destination]),
      searchOpenTasksRecordingConversation: jest.fn(async () => []),
      findTaskByExactTitleUpdatedSince: jest.fn(async () => null),
      commentOnTask,
      createTask: jest.fn(async () => destination),
    };
    const useCase = new ProcessInboundMessagesUseCase({
      taskRepository,
      triageRepository: {
        runTriage: jest.fn(async () => ({
          rawText: JSON.stringify({
            judgements: [
              {
                messageId: phoneMessage.messageId,
                category: 'record',
                candidateIssueUrl: null,
              },
            ],
          }),
          inputTokens: 1,
          outputTokens: 1,
        })),
      },
      processedStateRepository: {
        isProcessed: jest.fn(async () => false),
        markProcessed,
      },
      threadIdOfRfcMessageId: jest.fn(async () => null),
    });
    const input = {
      project,
      triageModel: 'triage-model',
      criteriaText: 'criteria',
      messages: [phoneMessage],
      reserveNewTask: () => true,
    };

    await expect(useCase.execute(input)).rejects.toThrow(
      'destination marker write failed',
    );

    await useCase.execute(input);

    expect(commentOnTask).toHaveBeenCalledTimes(1);
    expect(commentOnTask).toHaveBeenCalledWith(
      destination.issueUrl,
      expect.any(String),
    );
  });

  it('wakes a destination again when its persisted marker skips the comment', async () => {
    const messageKey = `gmail:${phoneMessage.messageId}`;
    const markerKey = `inbound-body-commented:${messageKey}:${phoneTasks[0].issueUrl}`;
    const processedKeys = new Set<string>();
    let rejectMessageKey = true;
    const commentOnTask = jest.fn(async () => undefined);
    const inboundStatusWake = { run: jest.fn(async () => undefined) };
    const markProcessed = jest.fn(async (keys: string[]) => {
      if (rejectMessageKey && keys.includes(messageKey)) {
        for (const key of keys) {
          if (key !== messageKey) processedKeys.add(key);
        }
        rejectMessageKey = false;
        throw new Error('cycle interrupted after comment');
      }
      for (const key of keys) processedKeys.add(key);
    });
    const taskRepository: InboundTaskRepository = {
      searchOpenTasksMentioning: jest.fn(async () => [phoneTasks[0]]),
      searchOpenTasksRecordingConversation: jest.fn(async () => []),
      findTaskByExactTitleUpdatedSince: jest.fn(async () => null),
      commentOnTask,
      createTask: jest.fn(async () => phoneTasks[0]),
    };
    const buildUseCase = () =>
      new ProcessInboundMessagesUseCase({
        taskRepository,
        triageRepository: {
          runTriage: jest.fn(async () => ({
            rawText: JSON.stringify({
              judgements: [
                {
                  messageId: phoneMessage.messageId,
                  category: 'record',
                  candidateIssueUrl: null,
                },
              ],
            }),
            inputTokens: 1,
            outputTokens: 1,
          })),
        },
        processedStateRepository: {
          isProcessed: jest.fn(async (key: string) => processedKeys.has(key)),
          markProcessed,
        },
        threadIdOfRfcMessageId: jest.fn(async () => null),
        inboundStatusWake,
      });
    const input = {
      project,
      triageModel: 'triage-model',
      criteriaText: 'criteria',
      messages: [phoneMessage],
      reserveNewTask: () => true,
    };

    await expect(buildUseCase().execute(input)).rejects.toThrow(
      'cycle interrupted after comment',
    );
    inboundStatusWake.run.mockClear();

    await buildUseCase().execute(input);

    expect(commentOnTask).toHaveBeenCalledTimes(1);
    expect(inboundStatusWake.run).toHaveBeenCalledWith(
      expect.objectContaining({ issueUrl: phoneTasks[0].issueUrl }),
    );
    expect(processedKeys).toContain(markerKey);
  });

  it('does not repeat a comment after restarting with a rejected marker write', async () => {
    const destination = phoneTasks[0];
    const postedComments: { issueUrl: string; body: string }[] = [];
    let hasCommented = false;
    let markerWriteFailed = false;
    const commentOnTask = jest.fn(async (issueUrl: string, body: string) => {
      postedComments.push({ issueUrl, body });
      hasCommented = true;
    });
    const markProcessed = jest.fn(async () => {
      if (hasCommented && !markerWriteFailed) {
        markerWriteFailed = true;
        throw new Error('destination marker write failed');
      }
    });
    const taskRepository: InboundTaskRepository = {
      searchOpenTasksMentioning: jest.fn(async () => [destination]),
      searchOpenTasksRecordingConversation: jest.fn(async () => []),
      findTaskByExactTitleUpdatedSince: jest.fn(async () => null),
      inboundMessageRecordedOn: jest.fn(async (issueUrl, message) =>
        postedComments.some(
          (comment) =>
            comment.issueUrl === issueUrl &&
            comment.body === inboundTaskCommentBodyOf(message),
        ),
      ),
      commentOnTask,
      createTask: jest.fn(async () => destination),
    };
    const processedStateRepository: InboundProcessedStateRepository = {
      isProcessed: jest.fn(async () => false),
      markProcessed,
    };
    const buildUseCase = () =>
      new ProcessInboundMessagesUseCase({
        taskRepository,
        triageRepository: {
          runTriage: jest.fn(async () => ({
            rawText: JSON.stringify({
              judgements: [
                {
                  messageId: phoneMessage.messageId,
                  category: 'record',
                  candidateIssueUrl: null,
                },
              ],
            }),
            inputTokens: 1,
            outputTokens: 1,
          })),
        },
        processedStateRepository,
        threadIdOfRfcMessageId: jest.fn(async () => null),
      });
    const input = {
      project,
      triageModel: 'triage-model',
      criteriaText: 'criteria',
      messages: [phoneMessage],
      reserveNewTask: () => true,
    };

    await expect(buildUseCase().execute(input)).rejects.toThrow(
      'destination marker write failed',
    );
    await buildUseCase().execute(input);

    expect(commentOnTask).toHaveBeenCalledTimes(1);
    expect(commentOnTask).toHaveBeenCalledWith(
      destination.issueUrl,
      expect.any(String),
    );
  });

  it('does not repeat a chat comment after restarting with a rejected marker write', async () => {
    const destination = phoneTasks[0];
    const message: InboundMessage = {
      messageId: 'chat-restart-record-1',
      channel: 'chat',
      conversationId: 'chat-restart-thread-1',
      senderAddress: 'spaces/AAA/messages/BBB',
      senderDisplayName: null,
      sentAtIso: '2026-12-28T02:00:00Z',
      subject: 'Chat restart record',
      body: 'Chat restart record body',
      labelIds: [],
      isSentByMailbox: false,
    };
    const postedComments: { issueUrl: string; body: string }[] = [];
    let markerWriteFailed = false;
    const commentOnTask = jest.fn(async (issueUrl: string, body: string) => {
      postedComments.push({ issueUrl, body });
    });
    const markProcessed = jest.fn(async () => {
      if (postedComments.length > 0 && !markerWriteFailed) {
        markerWriteFailed = true;
        throw new Error('destination marker write failed');
      }
    });
    const taskRepository: InboundTaskRepository = {
      searchOpenTasksMentioning: jest.fn(async () => [destination]),
      searchOpenTasksRecordingConversation: jest.fn(async () => []),
      findTaskByExactTitleUpdatedSince: jest.fn(async () => null),
      inboundMessageRecordedOn: jest.fn(async (issueUrl, recordedMessage) =>
        postedComments.some(
          (comment) =>
            comment.issueUrl === issueUrl &&
            comment.body === inboundTaskCommentBodyOf(recordedMessage),
        ),
      ),
      commentOnTask,
      createTask: jest.fn(async () => destination),
    };
    const processedStateRepository: InboundProcessedStateRepository = {
      isProcessed: jest.fn(async () => false),
      markProcessed,
    };
    const buildUseCase = () =>
      new ProcessInboundMessagesUseCase({
        taskRepository,
        triageRepository: {
          runTriage: jest.fn(async ({ prompt }) => {
            if (prompt === buildInboundDistinctiveNamesPrompt(message))
              return {
                rawText: JSON.stringify({ names: ['Chat'] }),
                inputTokens: 1,
                outputTokens: 1,
              };
            if (prompt.includes('Decide whether the inbound message continues'))
              return {
                rawText: JSON.stringify({ continuedTaskUrl: null }),
                inputTokens: 1,
                outputTokens: 1,
              };
            return {
              rawText: JSON.stringify({
                judgements: [
                  {
                    messageId: message.messageId,
                    category: 'action',
                    candidateIssueUrl: destination.issueUrl,
                  },
                ],
              }),
              inputTokens: 1,
              outputTokens: 1,
            };
          }),
        },
        processedStateRepository,
        threadIdOfRfcMessageId: jest.fn(async () => null),
        skippedMessageLog: { append: jest.fn(async () => undefined) },
      });
    const input = {
      project,
      triageModel: 'triage-model',
      criteriaText: 'criteria',
      messages: [message],
      reserveNewTask: () => true,
    };

    await expect(buildUseCase().execute(input)).rejects.toThrow(
      'destination marker write failed',
    );
    await buildUseCase().execute(input);

    expect(commentOnTask).toHaveBeenCalledTimes(1);
    expect(commentOnTask).toHaveBeenCalledWith(
      destination.issueUrl,
      expect.any(String),
    );
  });

  it('waits for the destination marker before commenting on the next destination', async () => {
    const messageKey = `gmail:${phoneMessage.messageId}`;
    const markerKey = `inbound-body-commented:${messageKey}:${phoneTasks[0].issueUrl}`;
    let resolveMarker: () => void = () => {
      throw new Error('marker resolver was not initialized');
    };
    const markerWrite = new Promise<void>((resolve) => {
      resolveMarker = resolve;
    });
    const markProcessed = jest.fn(async (keys: string[]) => {
      if (keys.includes(markerKey)) await markerWrite;
    });
    const commentOnTask = jest.fn(async () => undefined);
    const taskRepository: InboundTaskRepository = {
      searchOpenTasksMentioning: jest.fn(async () => phoneTasks),
      searchOpenTasksRecordingConversation: jest.fn(async () => []),
      findTaskByExactTitleUpdatedSince: jest.fn(async () => null),
      commentOnTask,
      createTask: jest.fn(async () => phoneTasks[0]),
    };
    const processedStateRepository: InboundProcessedStateRepository = {
      isProcessed: jest.fn(async () => false),
      markProcessed,
    };
    const triageRepository: InboundTriageRepository = {
      runTriage: jest.fn(async () => ({
        rawText: JSON.stringify({
          judgements: [
            {
              messageId: phoneMessage.messageId,
              category: 'record',
              candidateIssueUrl: null,
            },
          ],
        }),
        inputTokens: 1,
        outputTokens: 1,
      })),
    };
    const useCase = new ProcessInboundMessagesUseCase({
      taskRepository,
      triageRepository,
      processedStateRepository,
      threadIdOfRfcMessageId: jest.fn(async () => null),
    });

    const execution = useCase.execute({
      project,
      triageModel: 'triage-model',
      criteriaText: 'criteria',
      messages: [phoneMessage],
      reserveNewTask: () => true,
    });
    await new Promise<void>((resolve) => setImmediate(resolve));

    expect(commentOnTask).toHaveBeenCalledTimes(1);
    expect(commentOnTask).toHaveBeenCalledWith(
      phoneTasks[0].issueUrl,
      expect.any(String),
    );
    expect(commentOnTask).not.toHaveBeenCalledWith(
      phoneTasks[1].issueUrl,
      expect.any(String),
    );

    resolveMarker();
    await execution;

    expect(commentOnTask).toHaveBeenCalledWith(
      phoneTasks[1].issueUrl,
      expect.any(String),
    );
  });
});
