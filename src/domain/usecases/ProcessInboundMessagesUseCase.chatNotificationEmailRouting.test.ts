import type {
  CandidateTask,
  InboundMessage,
} from '../entities/inboundMessage/InboundMessage';
import type { InboundIngestProjectConfig } from '../entities/inboundMessage/InboundIngestConfig';
import type { InboundTaskRepository } from './adapter-interfaces/InboundTaskRepository';
import type { InboundTriageRepository } from './adapter-interfaces/InboundTriageRepository';
import { gmailMessageToInboundMessage } from '../services/inboundMessage/inboundGmailMessage';
import type { GmailMessageResource } from '../services/inboundMessage/inboundGmailMessage';
import { ProcessInboundMessagesUseCase } from './ProcessInboundMessagesUseCase';
import {
  inboundNewTaskBodyOf,
  inboundTaskCommentBodyOf,
} from '../services/inboundMessage/inboundTaskComment';

const CHAT_SPACE_NAME = 'spaces/AAAAexample1';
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

const task = (issueNumber: number, body?: string): CandidateTask => ({
  issueUrl: `https://github.com/o/r/issues/${issueNumber}`,
  title: `Recording task ${issueNumber}`,
  ...(body === undefined ? {} : { body }),
});

const chatNotificationResource = (
  spaceId = 'AAAAexample1',
): GmailMessageResource => {
  const olderMessages = Array.from(
    { length: 190 },
    (_, index) => `Older message ${index} ${'context '.repeat(10)}`,
  ).join('\r\n\r\n');
  const plainText = [
    'Google Chat notification',
    'Taro Example (taro@example.com) sent a message',
    olderMessages,
    'NEWEST MESSAGE: please record this receipt and follow up',
    'receipt_example.jpg',
    'Open in Chat',
    'Google LLC',
    '1600 Amphitheatre Parkway',
    'Mountain View, CA 94043',
    'Replies to this email are not supported.',
  ].join('\r\n');
  return {
    id: 'msg-chat-notification-1',
    threadId: 'thread-chat-notification-1',
    internalDate: '1734048000000',
    labelIds: ['UNREAD', 'CATEGORY_UPDATES', 'INBOX'],
    payload: {
      mimeType: 'multipart/alternative',
      headers: [
        {
          name: 'From',
          value: 'Taro Example (via Google Chat) <chat-noreply@google.com>',
        },
        { name: 'Subject', value: 'Google Chat notification' },
        { name: 'To', value: '<mailbox@example.com>' },
        { name: 'Message-ID', value: '<synthetic@notifications.google.com>' },
        { name: 'X-Notifications', value: 'dynamite123' },
      ],
      parts: [
        {
          mimeType: 'text/plain',
          body: { data: Buffer.from(plainText).toString('base64url') },
        },
        {
          mimeType: 'text/html',
          body: {
            data: Buffer.from(
              `<a href=https://chat.google.com/dm/${spaceId}/msg-chat-notification-1?cls=12&amp;cet=2>Chat</a>`,
            ).toString('base64url'),
          },
        },
      ],
    },
  };
};

const chatNotification = (): InboundMessage =>
  gmailMessageToInboundMessage(chatNotificationResource());

type Judgement = 'action' | 'record' | 'ignore';

const runIngest = async (options: {
  message?: InboundMessage;
  mentioningTasks?: CandidateTask[];
  searchMentioning?: (
    repository: { taskRepository: string; projectUrl: string },
    text: string,
  ) => Promise<CandidateTask[]>;
  recordingTasks?: CandidateTask[];
  taskRecordsConversation?: (
    task: CandidateTask,
    spaceName: string,
  ) => Promise<boolean>;
  judgement?: Judgement;
  candidateIssueUrl?: string;
}) => {
  const message = options.message ?? chatNotification();
  const createdTask = task(99, 'Created task');
  const runTriage = jest.fn<
    ReturnType<InboundTriageRepository['runTriage']>,
    Parameters<InboundTriageRepository['runTriage']>
  >(async () => ({
    rawText: JSON.stringify({
      judgements: [
        {
          messageId: message.messageId,
          category: options.judgement ?? 'action',
          ...(options.judgement === 'ignore'
            ? {}
            : {
                candidateIssueUrl:
                  options.candidateIssueUrl ??
                  options.mentioningTasks?.[0]?.issueUrl ??
                  'new',
              }),
        },
      ],
    }),
    inputTokens: 1,
    outputTokens: 1,
  }));
  const commentOnTask = jest.fn<Promise<void>, [string, string]>(
    async () => undefined,
  );
  const createTask = jest.fn(async () => createdTask);
  const searchOpenTasksMentioning = jest.fn(
    options.searchMentioning ??
      (async (
        _repository: { taskRepository: string; projectUrl: string },
        text: string,
      ) => (text === CHAT_SPACE_NAME ? (options.mentioningTasks ?? []) : [])),
  );
  const searchOpenTasksRecordingConversation = jest.fn(
    async (
      _repository: { taskRepository: string; projectUrl: string },
      spaceName: string,
    ) => (spaceName === CHAT_SPACE_NAME ? (options.recordingTasks ?? []) : []),
  );
  const taskRepository: InboundTaskRepository = {
    searchOpenTasksMentioning,
    searchOpenTasksMentioningAny: jest.fn(async () => []),
    searchOpenTasksRecordingConversation,
    searchOpenTasksMentioningSentMessages: jest.fn(async () => []),
    taskRecordsConversation:
      options.taskRecordsConversation ?? (async () => false),
    findTaskByExactTitleUpdatedSince: jest.fn(async () => null),
    commentOnTask,
    createTask,
  };
  const useCase = new ProcessInboundMessagesUseCase({
    taskRepository,
    processedStateRepository: {
      isProcessed: async () => false,
      markProcessed: jest.fn(async () => undefined),
    },
    triageRepository: { runTriage },
    threadIdOfRfcMessageId: jest.fn(async () => null),
  });
  const result = await useCase.execute({
    project,
    triageModel: 'triage-model',
    criteriaText: 'criteria',
    messages: [message],
    reserveNewTask: () => true,
  });
  return {
    result,
    runTriage,
    searchOpenTasksMentioning,
    searchOpenTasksRecordingConversation,
    commentOnTask,
    createTask,
  };
};

describe('ProcessInboundMessagesUseCase Chat notification email routing', () => {
  it('keeps the newest message and footer line in comment and new-task bodies', () => {
    const message = chatNotification();

    expect(message.body.length).toBeGreaterThan(2000);
    expect(inboundTaskCommentBodyOf(message)).toContain(
      'NEWEST MESSAGE: please record this receipt and follow up',
    );
    expect(inboundTaskCommentBodyOf(message)).toContain(
      'Replies to this email are not supported.',
    );
    expect(inboundNewTaskBodyOf(message)).toContain(
      'NEWEST MESSAGE: please record this receipt and follow up',
    );
    expect(inboundNewTaskBodyOf(message)).toContain(
      'Replies to this email are not supported.',
    );
  });

  it('pins a Gmail message without chatSpaceName to the existing no-match behavior', async () => {
    const message = { ...chatNotification(), chatSpaceName: undefined };
    const { result, commentOnTask, createTask } = await runIngest({
      message,
      searchMentioning: async () => [],
    });

    expect(commentOnTask).not.toHaveBeenCalled();
    expect(createTask).toHaveBeenCalledTimes(1);
    expect(result.outcomes[0]).toEqual(
      expect.objectContaining({ outcome: 'taskCreated' }),
    );
  });

  it('does not pin an agent comment that mentions a Chat space only in prose', async () => {
    const message = chatNotification();

    const { result, commentOnTask, createTask } = await runIngest({
      message: { ...message, chatSpaceName: CHAT_SPACE_NAME },
      searchMentioning: async (_repository, text) =>
        text === CHAT_SPACE_NAME
          ? [task(2, 'The agent comment mentions the Chat space in prose.')]
          : [],
      recordingTasks: [],
      taskRecordsConversation: async () => false,
      candidateIssueUrl: 'new',
    });

    expect(commentOnTask).not.toHaveBeenCalled();
    expect(createTask).toHaveBeenCalledTimes(1);
    expect(result.outcomes[0]).toEqual(
      expect.objectContaining({ outcome: 'taskCreated' }),
    );
  });

  it.each([
    ['action', 'threadMatchedWoken'],
    ['record', 'threadMatchedNotWoken'],
    ['ignore', 'threadMatchedNotWoken'],
  ] as const)(
    'routes a single body-recording task and reports %s as %s',
    async (judgement, outcome) => {
      const existingTask = task(3, `Receipt follow-up in ${CHAT_SPACE_NAME}.`);
      const { result, commentOnTask, createTask, searchOpenTasksMentioning } =
        await runIngest({
          judgement,
          mentioningTasks: [existingTask],
        });

      expect(searchOpenTasksMentioning).toHaveBeenCalledWith(
        project,
        CHAT_SPACE_NAME,
      );
      expect(commentOnTask).toHaveBeenCalledWith(
        existingTask.issueUrl,
        expect.stringContaining(
          'NEWEST MESSAGE: please record this receipt and follow up',
        ),
      );
      expect(commentOnTask.mock.calls[0]?.[1]).toContain('Conversation id:');
      expect(createTask).not.toHaveBeenCalled();
      expect(result.outcomes[0]).toEqual(
        expect.objectContaining({
          outcome,
          issueUrl: existingTask.issueUrl,
        }),
      );
    },
  );

  it('routes a task returned as recording the Chat space', async () => {
    const existingTask = task(4);
    const {
      result,
      commentOnTask,
      createTask,
      searchOpenTasksRecordingConversation,
    } = await runIngest({
      recordingTasks: [existingTask],
      taskRecordsConversation: async (_task, spaceName) =>
        spaceName === CHAT_SPACE_NAME,
    });

    expect(searchOpenTasksRecordingConversation).toHaveBeenCalledWith(
      project,
      CHAT_SPACE_NAME,
    );
    expect(commentOnTask).toHaveBeenCalledWith(
      existingTask.issueUrl,
      expect.stringContaining(
        'NEWEST MESSAGE: please record this receipt and follow up',
      ),
    );
    expect(commentOnTask.mock.calls[0]?.[1]).toContain('Conversation id:');
    expect(createTask).not.toHaveBeenCalled();
    expect(result.outcomes[0]).toEqual(
      expect.objectContaining({ outcome: 'threadMatchedWoken' }),
    );
  });

  it('does not match a task whose token continues as spaces/XY', async () => {
    const nonMatchingTask = task(
      5,
      `A different task records ${CHAT_SPACE_NAME}B.`,
    );
    const { result, commentOnTask, createTask } = await runIngest({
      mentioningTasks: [nonMatchingTask],
      candidateIssueUrl: 'new',
    });

    expect(commentOnTask).not.toHaveBeenCalled();
    expect(createTask).toHaveBeenCalledTimes(1);
    expect(result.outcomes[0]).toEqual(
      expect.objectContaining({ outcome: 'taskCreated' }),
    );
  });

  it('offers two body-recording tasks as candidates', async () => {
    const firstTask = task(6, `First task records ${CHAT_SPACE_NAME}.`);
    const secondTask = task(7, `Second task records ${CHAT_SPACE_NAME}.`);
    const { runTriage, commentOnTask, createTask } = await runIngest({
      mentioningTasks: [firstTask, secondTask],
      candidateIssueUrl: secondTask.issueUrl,
    });

    const prompt = runTriage.mock.calls[0]?.[0].prompt ?? '';
    expect(prompt).toContain(firstTask.issueUrl);
    expect(prompt).toContain(secondTask.issueUrl);
    expect(commentOnTask).toHaveBeenCalledWith(
      secondTask.issueUrl,
      expect.stringContaining(
        'NEWEST MESSAGE: please record this receipt and follow up',
      ),
    );
    expect(commentOnTask.mock.calls[0]?.[1]).toContain('Conversation id:');
    expect(createTask).not.toHaveBeenCalled();
  });

  it('records a matching task from another repository on the board', async () => {
    const boardTask = {
      issueUrl: 'https://github.com/o/other-repo/issues/88',
      title: 'Board task in another repository',
      body: `A board task records ${CHAT_SPACE_NAME}.`,
    };
    const { result, searchOpenTasksMentioning, commentOnTask, createTask } =
      await runIngest({ mentioningTasks: [boardTask] });

    expect(searchOpenTasksMentioning).toHaveBeenCalledWith(
      project,
      CHAT_SPACE_NAME,
    );
    expect(commentOnTask).toHaveBeenCalledWith(
      boardTask.issueUrl,
      expect.any(String),
    );
    expect(createTask).not.toHaveBeenCalled();
    expect(result.outcomes[0]).toEqual(
      expect.objectContaining({ issueUrl: boardTask.issueUrl }),
    );
  });
});
