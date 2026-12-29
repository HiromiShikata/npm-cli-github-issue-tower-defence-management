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

const task = (
  issueNumber: string,
  title: string,
  body?: string,
): CandidateTask => ({
  issueUrl: `https://github.com/example-owner/example-tasks/issues/${issueNumber}`,
  title,
  body,
});

const platformAMessage = (body: string): InboundMessage => ({
  messageId: 'm1',
  channel: 'gmail',
  conversationId: 'conversation-1',
  senderAddress: 'info@platforma.example.test',
  sentAtIso: '2026-12-22T18:05:00Z',
  subject: '【PlatformA】1件の交渉ルームに新着メッセージがあります',
  body,
  labelIds: [],
  isSentByMailbox: false,
  senderDisplayName: null,
});

type RunOptions = {
  inbound: InboundMessage;
  mentioningTasks?: CandidateTask[];
  conversationTasks?: CandidateTask[];
  triageCandidateIssueUrl: string | ((prompt: string) => string);
  triageCategory?: 'action' | 'ignore';
};

const runWith = async ({
  inbound,
  mentioningTasks = [],
  conversationTasks = [],
  triageCandidateIssueUrl,
  triageCategory = 'action',
}: RunOptions) => {
  const search = jest.fn(async () => mentioningTasks);
  const recordingSearch = jest.fn(async () => conversationTasks);
  const comment = jest.fn(async () => undefined);
  const createTask = jest.fn(async () => task('199', 'Created task'));
  const triage = jest.fn(
    async (_request: { model: string; prompt: string }) => ({
      rawText: JSON.stringify({
        judgements: [
          {
            messageId: inbound.messageId,
            category: triageCategory,
            candidateIssueUrl:
              typeof triageCandidateIssueUrl === 'function'
                ? triageCandidateIssueUrl(_request.prompt)
                : triageCandidateIssueUrl,
          },
        ],
      }),
      inputTokens: 1,
      outputTokens: 1,
    }),
  );
  const taskRepository: InboundTaskRepository = {
    searchOpenTasksMentioning: search,
    searchOpenTasksRecordingConversation: recordingSearch,
    searchOpenTasksMentioningSentMessages: jest.fn(async () => []),
    findTaskByExactTitleUpdatedSince: jest.fn(async () => null),
    commentOnTask: comment,
    createTask,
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
    threadIdOfRfcMessageId: jest.fn(async () => null),
    sentMessagesOfThread: jest.fn(async () => []),
  }).execute({
    project,
    triageModel: 'claude-haiku-5-5',
    criteriaText: 'criteria',
    messages: [inbound],
    reserveNewTask: () => true,
  });
  return { comment, createTask, result, search, recordingSearch, triage };
};

const noticeBody = (dealId: string, roomId: string): string =>
  `PlatformA 国内最大級の取引プラットフォーム PlatformA【プラットフォームA】 あなたの交渉に、交渉相手より新着メッセージが届いています。 ご確認のうえ、ご返信いただきますようお願いいたします。 ▼ 新着メッセージのある交渉ルーム 取引 案件ID：${dealId} ／ 交渉ルームID：${roomId} 【listing title】 最新の受信：2026/12/22 18:05 https://www.platforma.example.test/mypage/message/?channelId=300011&utm_content=room_card&utm_source=mail&utm_medium=email&utm_campaign=message-unread この交渉ルームを開く ＞ https://www.platforma.example.test/mypage/message/?utm_content=room_list&utm_source=mail&utm_medium=email`;

describe('ProcessInboundMessagesUseCase platform notices sharing a thread', () => {
  it('routes a different deal to the identifier task instead of the thread task', async () => {
    const threadTask = task(
      '101',
      'Open thread task',
      noticeBody('S20002', 'B300002'),
    );
    const identifierTask = task('102', 'Open task for S10001');

    const { comment, result } = await runWith({
      inbound: platformAMessage(noticeBody('S10001', 'B300001')),
      conversationTasks: [threadTask],
      mentioningTasks: [identifierTask],
      triageCandidateIssueUrl: (prompt) =>
        prompt.includes(identifierTask.issueUrl)
          ? identifierTask.issueUrl
          : threadTask.issueUrl,
    });

    expect(comment).toHaveBeenCalledWith(
      identifierTask.issueUrl,
      expect.any(String),
    );
    expect(comment).not.toHaveBeenCalledWith(
      threadTask.issueUrl,
      expect.any(String),
    );
    expect(result.outcomes).toContainEqual(
      expect.objectContaining({
        outcome: 'actionOnExistingTask',
        issueUrl: identifierTask.issueUrl,
      }),
    );
    expect(result.outcomes).not.toContainEqual(
      expect.objectContaining({
        outcome: 'threadMatchedWoken',
        issueUrl: threadTask.issueUrl,
      }),
    );
  });

  it('creates a new task instead of commenting on a different-deal thread task', async () => {
    const threadTask = task(
      '103',
      'Open thread task',
      noticeBody('S20002', 'B300002'),
    );

    const { comment, createTask, result } = await runWith({
      inbound: platformAMessage(noticeBody('S10001', 'B300001')),
      conversationTasks: [threadTask],
      triageCandidateIssueUrl: 'new',
    });

    expect(createTask).toHaveBeenCalledTimes(1);
    expect(comment).not.toHaveBeenCalledWith(
      threadTask.issueUrl,
      expect.any(String),
    );
    expect(result.outcomes).toContainEqual(
      expect.objectContaining({ outcome: 'taskCreated' }),
    );
  });

  it('comments on the identifier task when a blocked thread task is ignored', async () => {
    const threadTask = task(
      '112',
      'Open thread task for S20002',
      noticeBody('S20002', 'B300002'),
    );
    const identifierTask = task('113', 'Open task for S10001');

    const { comment, result } = await runWith({
      inbound: platformAMessage(noticeBody('S10001', 'B300001')),
      conversationTasks: [threadTask],
      mentioningTasks: [identifierTask],
      triageCandidateIssueUrl: identifierTask.issueUrl,
      triageCategory: 'ignore',
    });

    expect(comment).toHaveBeenCalledWith(
      identifierTask.issueUrl,
      expect.any(String),
    );
    expect(comment).not.toHaveBeenCalledWith(
      threadTask.issueUrl,
      expect.any(String),
    );
    expect(result.outcomes).toContainEqual(
      expect.objectContaining({ outcome: 'threadMatchedNotWoken' }),
    );
  });

  it('keeps a same-deal thread match', async () => {
    const threadTask = task(
      '104',
      'Open thread task',
      noticeBody('S10001', 'B300001'),
    );

    const { comment, result } = await runWith({
      inbound: platformAMessage(noticeBody('S10001', 'B300001')),
      conversationTasks: [threadTask],
      triageCandidateIssueUrl: threadTask.issueUrl,
    });

    expect(comment).toHaveBeenCalledWith(
      threadTask.issueUrl,
      expect.any(String),
    );
    expect(result.outcomes).toContainEqual(
      expect.objectContaining({
        outcome: 'threadMatchedWoken',
        issueUrl: threadTask.issueUrl,
      }),
    );
  });

  it('keeps a thread match when a reply quotes only a member number', async () => {
    const threadTask = task(
      '105',
      'Open thread task',
      noticeBody('S32081', 'B320801'),
    );

    const { comment, result } = await runWith({
      inbound: platformAMessage('返信本文 会員番号 12345678'),
      conversationTasks: [threadTask],
      triageCandidateIssueUrl: threadTask.issueUrl,
    });

    expect(comment).toHaveBeenCalledWith(
      threadTask.issueUrl,
      expect.any(String),
    );
    expect(result.outcomes).toContainEqual(
      expect.objectContaining({
        outcome: 'threadMatchedWoken',
        issueUrl: threadTask.issueUrl,
      }),
    );
  });

  it('keeps a thread match for a non-platform reply quoting a different labeled code', async () => {
    const threadTask = task('114', 'Open thread task for 取引 S10001');

    const { comment, result } = await runWith({
      inbound: {
        ...platformAMessage('返信本文に 注文 AB123456 を引用しています'),
        senderAddress: 'person@example.com',
      },
      conversationTasks: [threadTask],
      triageCandidateIssueUrl: threadTask.issueUrl,
    });

    expect(comment).toHaveBeenCalledWith(
      threadTask.issueUrl,
      expect.any(String),
    );
    expect(result.outcomes).toContainEqual(
      expect.objectContaining({
        outcome: 'threadMatchedWoken',
        issueUrl: threadTask.issueUrl,
      }),
    );
  });

  it('keeps a thread match when neither side has a labeled identifier', async () => {
    const threadTask = task(
      '105',
      'Open thread task',
      'Earlier message without an identifier',
    );

    const { comment, result } = await runWith({
      inbound: platformAMessage('PlatformA 新着メッセージがあります'),
      conversationTasks: [threadTask],
      triageCandidateIssueUrl: threadTask.issueUrl,
    });

    expect(comment).toHaveBeenCalledWith(
      threadTask.issueUrl,
      expect.any(String),
    );
    expect(result.outcomes).toContainEqual(
      expect.objectContaining({
        outcome: 'threadMatchedWoken',
        issueUrl: threadTask.issueUrl,
      }),
    );
  });

  it('does not pass a different-deal task from several thread matches to triage', async () => {
    const differentDealTask = task(
      '106',
      'Open thread task for S20002',
      noticeBody('S20002', 'B300002'),
    );
    const sameDealTask = task(
      '107',
      'Open thread task for S10001',
      noticeBody('S10001', 'B300001'),
    );
    const unlabeledTask = task('108', 'Open thread task without a deal ID');

    const { triage } = await runWith({
      inbound: platformAMessage(noticeBody('S10001', 'B300001')),
      conversationTasks: [differentDealTask, sameDealTask, unlabeledTask],
      triageCandidateIssueUrl: sameDealTask.issueUrl,
    });

    const prompt = triage.mock.calls[0]?.[0].prompt ?? '';
    expect(prompt).not.toContain(differentDealTask.issueUrl);
    expect(prompt).toContain(sameDealTask.issueUrl);
    expect(prompt).toContain(unlabeledTask.issueUrl);
  });

  it('does not pass a different-deal task from the early thread-match return to triage', async () => {
    const differentDealTask = task(
      '109',
      'Open thread task for S20002',
      noticeBody('S20002', 'B300002'),
    );
    const sameDealTask = task(
      '110',
      'Open thread task for S10001',
      noticeBody('S10001', 'B300001'),
    );
    const unlabeledTask = task('111', 'Open thread task without a deal ID');
    const otherTasks = Array.from({ length: 7 }, (_, index) =>
      task(String(112 + index), `Open thread task ${index + 1}`),
    );

    const { triage } = await runWith({
      inbound: platformAMessage(noticeBody('S10001', 'B300001')),
      conversationTasks: [
        differentDealTask,
        sameDealTask,
        unlabeledTask,
        ...otherTasks,
      ],
      triageCandidateIssueUrl: sameDealTask.issueUrl,
    });

    const prompt = triage.mock.calls[0]?.[0].prompt ?? '';
    expect(prompt).not.toContain(differentDealTask.issueUrl);
    expect(prompt).toContain(sameDealTask.issueUrl);
    expect(prompt).toContain(unlabeledTask.issueUrl);
  });
});
