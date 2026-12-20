import type { InboundInterimReplyPending } from '../entities/inboundMessage/InboundInterimReply';
import type { InboundIssueStatusRepository } from './adapter-interfaces/InboundIssueStatusRepository';
import type { InboundInterimReplyStateRepository } from './adapter-interfaces/InboundInterimReplyStateRepository';
import type { InboundThreadAnswerRepository } from './adapter-interfaces/InboundThreadAnswerRepository';
import { RunInboundInterimReplyTimerUseCase } from './RunInboundInterimReplyTimerUseCase';

const dueAtIso = '2026-12-20T00:00:00Z';
const reservation = (
  threadKey: string,
  issueUrl: string,
): InboundInterimReplyPending => ({
  issueUrl,
  threadKey,
  receivedAtIso: '2026-12-19T00:00:00Z',
  dueAtIso,
});

const stateRepositoryOf = (pending: InboundInterimReplyPending[]) => {
  let current = [...pending];
  const repository: InboundInterimReplyStateRepository = {
    readPending: async () => [...current],
    writePending: async (entries) => {
      current = [...entries];
    },
    upsertPending: async () => undefined,
    markNoticePosted: async () => undefined,
    removePending: async (entries) => {
      current = current.filter(
        (entry) =>
          !entries.some((removed) => removed.threadKey === entry.threadKey),
      );
    },
  };
  return repository;
};

const answerRepositoryOf = (
  answers: { threadKey: string; answeredAtIso: string }[],
) => {
  const repository: InboundThreadAnswerRepository = {
    readAnswers: async () => answers,
    recordAnswer: async () => undefined,
  };
  return repository;
};

const run = async (args: {
  pending: InboundInterimReplyPending[];
  answers: { threadKey: string; answeredAtIso: string }[];
  isDirectMessageSpace: (spaceName: string) => Promise<boolean>;
  issueStatusRepository?: InboundIssueStatusRepository;
}) => {
  const issueStatusRepository = args.issueStatusRepository ?? {
    readIssueStatus: async () => ({
      status: 'Awaiting Owner',
      isClosed: false,
    }),
    updateIssueStatus: async () => undefined,
  };
  return new RunInboundInterimReplyTimerUseCase({
    interimReplyStateRepository: stateRepositoryOf(args.pending),
    threadAnswerRepository: answerRepositoryOf(args.answers),
    issueStatusRepository,
    taskRepository: { commentOnTask: async () => undefined },
    dueCommentTemplate: 'Due {dueAtIso}',
    chatSpaceRepository: { isDirectMessageSpace: args.isDirectMessageSpace },
  }).execute({ nowIso: dueAtIso, dryRun: false });
};

describe('RunInboundInterimReplyTimerUseCase direct-message space matching', () => {
  it.each([
    {
      name: 'matches the direct-message-space answer key',
      answerKey: 'directMessageSpace:spaces/EXAMPLE1',
      reservationKey: 'directMessageSpace:spaces/EXAMPLE1',
      expectedReason: 'answered',
    },
    {
      name: 'matches a legacy thread-name answer key in the same space',
      answerKey: 'spaces/EXAMPLE1/threads/B',
      reservationKey: 'directMessageSpace:spaces/EXAMPLE1',
      expectedReason: 'answered',
    },
    {
      name: 'does not match an answer in another space',
      answerKey: 'directMessageSpace:spaces/EXAMPLE2',
      reservationKey: 'directMessageSpace:spaces/EXAMPLE1',
      expectedReason: 'noticePosted',
    },
  ])('$name', async ({ answerKey, reservationKey, expectedReason }) => {
    const result = await run({
      pending: [
        reservation(reservationKey, 'https://github.com/o/r/issues/12'),
      ],
      answers: [
        { threadKey: answerKey, answeredAtIso: '2026-12-19T12:00:00Z' },
      ],
      isDirectMessageSpace: async () => true,
    });
    expect(result.removed).toEqual([
      {
        issueUrl: 'https://github.com/o/r/issues/12',
        threadKey: reservationKey,
        reason: expectedReason,
      },
    ]);
  });

  it('catches one space lookup error and processes the other reservation', async () => {
    const first = reservation(
      'spaces/EXAMPLE1/threads/A',
      'https://github.com/o/r/issues/12',
    );
    const second = reservation(
      'spaces/EXAMPLE2/threads/A',
      'https://github.com/o/r/issues/13',
    );
    const result = await run({
      pending: [first, second],
      answers: [
        {
          threadKey: 'spaces/EXAMPLE1/threads/B',
          answeredAtIso: '2026-12-19T12:00:00Z',
        },
        {
          threadKey: 'spaces/EXAMPLE2/threads/B',
          answeredAtIso: '2026-12-19T12:00:00Z',
        },
      ],
      isDirectMessageSpace: async (spaceName) => {
        if (spaceName === 'spaces/EXAMPLE1')
          throw new Error('space lookup failed');
        return true;
      },
    });
    expect(result.failed).toEqual([
      {
        issueUrl: first.issueUrl,
        threadKey: first.threadKey,
        reason: 'space lookup failed',
      },
    ]);
    expect(result.removed).toEqual([
      {
        issueUrl: second.issueUrl,
        threadKey: second.threadKey,
        reason: 'answered',
      },
    ]);
  });
});
