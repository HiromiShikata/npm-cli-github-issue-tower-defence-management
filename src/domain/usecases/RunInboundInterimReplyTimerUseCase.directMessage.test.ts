import type { InboundMessage } from '../entities/inboundMessage/InboundMessage';
import type { InboundInterimReplyPending } from '../entities/inboundMessage/InboundInterimReply';
import type { InboundThreadAnswer } from '../entities/inboundMessage/InboundThreadAnswer';
import type { InboundInterimReplyStateRepository } from './adapter-interfaces/InboundInterimReplyStateRepository';
import type { InboundIssueStatusRepository } from './adapter-interfaces/InboundIssueStatusRepository';
import type { InboundThreadAnswerRepository } from './adapter-interfaces/InboundThreadAnswerRepository';
import { RunInboundInterimReplyTimerUseCase } from './RunInboundInterimReplyTimerUseCase';
import { inboundThreadAnswerOf } from '../services/inboundMessage/inboundThreadAnswer';
import { inboundThreadKeyOf } from '../services/inboundMessage/inboundThreadKey';

const dueAtIso = '2026-12-18T13:00:00Z';
const issueUrl = 'https://github.com/o/r/issues/12';
const dueCommentTemplate =
  'Interim reply due at {dueAtIso}; no owner reply in the thread yet.';
const ownerSenderIds = ['users/1'];

const chatMessage = (overrides: Partial<InboundMessage>): InboundMessage => ({
  messageId: 'spaces/S1/messages/M1',
  channel: 'chat',
  conversationId: 'spaces/S1/threads/T1',
  senderAddress: 'users/999',
  senderDisplayName: null,
  sentAtIso: '2026-12-18T10:00:00Z',
  subject: '',
  body: 'question',
  labelIds: [],
  isSentByMailbox: false,
  ...overrides,
});

// Direct-message space: every post is its own thread, the space is shared.
const directMessageOrigin = chatMessage({
  messageId: 'spaces/D1/messages/M1',
  conversationId: 'spaces/D1/threads/A',
  directMessageSpaceName: 'spaces/D1',
});
const directMessageReply = chatMessage({
  messageId: 'spaces/D1/messages/M2',
  conversationId: 'spaces/D1/threads/B',
  directMessageSpaceName: 'spaces/D1',
  senderAddress: 'users/1',
  sentAtIso: '2026-12-18T10:30:00Z',
  body: 'answer',
  isSentByMailbox: true,
});

// Threaded space: the reply is in a different thread of the same space.
const threadedOrigin = chatMessage({
  messageId: 'spaces/S1/messages/M1',
  conversationId: 'spaces/S1/threads/T1',
});
const threadedReply = chatMessage({
  messageId: 'spaces/S1/messages/M2',
  conversationId: 'spaces/S1/threads/T2',
  senderAddress: 'users/1',
  sentAtIso: '2026-12-18T10:30:00Z',
  body: 'answer',
  isSentByMailbox: true,
});

const reservationFor = (
  origin: InboundMessage,
): InboundInterimReplyPending => ({
  issueUrl,
  threadKey: inboundThreadKeyOf(origin),
  receivedAtIso: origin.sentAtIso,
  dueAtIso,
});

const inMemoryState = (pending: InboundInterimReplyPending[]) => {
  let state = [...pending];
  const stateRepository: InboundInterimReplyStateRepository = {
    readPending: async () => [...state],
    writePending: async (entries) => {
      state = [...entries];
    },
    upsertPending: async () => undefined,
    markNoticePosted: async () => undefined,
    removePending: async (entries) => {
      state = state.filter(
        (entry) =>
          !entries.some(
            (removed) =>
              removed.issueUrl === entry.issueUrl &&
              removed.threadKey === entry.threadKey,
          ),
      );
    },
  };
  return { stateRepository, current: () => state };
};

const inMemoryAnswers = () => {
  const recorded: InboundThreadAnswer[] = [];
  const answerRepository: InboundThreadAnswerRepository = {
    readAnswers: async () => [...recorded],
    recordAnswer: async (answer) => {
      recorded.push(answer);
    },
  };
  return { answerRepository };
};

// Records the reply through inboundThreadAnswerOf, as the ingest path does.
const recordReply = async (
  answerRepository: InboundThreadAnswerRepository,
  reply: InboundMessage,
): Promise<void> => {
  const answer = inboundThreadAnswerOf(reply, ownerSenderIds);
  if (answer === null) throw new Error('reply was not recorded as an answer');
  await answerRepository.recordAnswer(answer);
};

const runDueTimer = async (args: {
  origin: InboundMessage;
  reply: InboundMessage;
}) => {
  const { stateRepository } = inMemoryState([reservationFor(args.origin)]);
  const { answerRepository } = inMemoryAnswers();
  await recordReply(answerRepository, args.reply);
  const issueStatusRepository: InboundIssueStatusRepository = {
    readIssueStatus: async () => ({
      status: 'Awaiting Owner',
      isClosed: false,
    }),
    updateIssueStatus: async () => undefined,
  };
  const commentOnTask = async () => undefined;
  const useCase = new RunInboundInterimReplyTimerUseCase({
    interimReplyStateRepository: stateRepository,
    threadAnswerRepository: answerRepository,
    issueStatusRepository,
    taskRepository: { commentOnTask },
    dueCommentTemplate,
  });
  return useCase.execute({ nowIso: dueAtIso, dryRun: false });
};

describe('RunInboundInterimReplyTimerUseCase with direct-message replies', () => {
  it('removes the reservation as answered when a direct-message reply in another thread of the same space is recorded', async () => {
    const result = await runDueTimer({
      origin: directMessageOrigin,
      reply: directMessageReply,
    });
    expect(result.removed).toEqual([
      {
        issueUrl,
        threadKey: inboundThreadKeyOf(directMessageOrigin),
        reason: 'answered',
      },
    ]);
  });

  it('does not remove as answered a threaded reply in another thread of the same space', async () => {
    const result = await runDueTimer({
      origin: threadedOrigin,
      reply: threadedReply,
    });
    expect(result.removed).toEqual([
      {
        issueUrl,
        threadKey: inboundThreadKeyOf(threadedOrigin),
        reason: 'noticePosted',
      },
    ]);
  });
});
