import type { InboundInterimReplyPending } from '../entities/inboundMessage/InboundInterimReply';
import type { InboundIssueStatusSnapshot } from './adapter-interfaces/InboundIssueStatusRepository';
import type { InboundInterimReplyStateRepository } from './adapter-interfaces/InboundInterimReplyStateRepository';
import type { InboundThreadAnswerRepository } from './adapter-interfaces/InboundThreadAnswerRepository';
import type { InboundThreadAnswer } from '../entities/inboundMessage/InboundThreadAnswer';
import { RunInboundInterimReplyTimerUseCase } from './RunInboundInterimReplyTimerUseCase';

const nowIso = '2026-12-18T13:00:00Z';
const dueCommentTemplate =
  'Interim reply due at {dueAtIso}; no owner reply in the thread yet.';
const issueUrl = 'https://placeholder.invalid/tasks/1';
const dueEntry: InboundInterimReplyPending = {
  issueUrl,
  threadKey: 'spaces/placeholder/threads/origin',
  receivedAtIso: '2026-12-18T10:00:00Z',
  dueAtIso: nowIso,
};
const laterAnswer: InboundThreadAnswer = {
  threadKey: 'spaces/placeholder/threads/answer',
  answeredAtIso: '2026-12-18T11:00:00Z',
};
const awaitingOwner: InboundIssueStatusSnapshot = {
  status: 'Awaiting Owner',
  isClosed: false,
};

class ChatLookupError extends Error {
  readonly retryable: boolean;
  readonly status: number | null;
  readonly spaceName: string;

  constructor(status: number | null, retryable: boolean) {
    super(status === null ? 'transient transport failure' : `HTTP ${status}`);
    this.retryable = retryable;
    this.status = status;
    this.spaceName = 'spaces/placeholder';
  }
}

const createHarness = (error: ChatLookupError) => {
  let pending = [dueEntry];
  const logged: string[] = [];
  const commentOnTask = jest.fn(async () => undefined);
  const stateRepository: InboundInterimReplyStateRepository = {
    readPending: async () => pending,
    writePending: async (entries) => {
      pending = [...entries];
    },
    upsertPending: async () => undefined,
    markNoticePosted: jest.fn(async (entry, noticePostedAtIso) => {
      pending = pending.map((candidate) =>
        candidate.issueUrl === entry.issueUrl &&
        candidate.threadKey === entry.threadKey
          ? { ...candidate, noticePostedAtIso }
          : candidate,
      );
    }),
    removePending: jest.fn(async (entries) => {
      pending = pending.filter(
        (candidate) =>
          !entries.some(
            (entry) =>
              entry.issueUrl === candidate.issueUrl &&
              entry.threadKey === candidate.threadKey,
          ),
      );
    }),
  };
  const issueStatusRepository = {
    readIssueStatus: jest.fn(async () => awaitingOwner),
    updateIssueStatus: jest.fn(async () => undefined),
  };
  const dependencies = {
    interimReplyStateRepository: stateRepository,
    threadAnswerRepository: {
      readAnswers: async () => [laterAnswer],
      recordAnswer: jest.fn(async () => undefined),
    } satisfies InboundThreadAnswerRepository,
    issueStatusRepository,
    taskRepository: { commentOnTask },
    dueCommentTemplate,
    chatSpaceRepository: {
      isDirectMessageSpace: async () => {
        throw error;
      },
    },
    errorSink: (value: unknown) => logged.push(String(value)),
  };
  const useCase = new RunInboundInterimReplyTimerUseCase(dependencies);
  return {
    execute: () => useCase.execute({ nowIso, dryRun: false }),
    pending: () => pending,
    logged,
    commentOnTask,
    issueStatusRepository,
  };
};

describe('RunInboundInterimReplyTimerUseCase chat lookup failure handling', () => {
  it.each([
    [400, false],
    [404, false],
  ])(
    'logs HTTP %s, treats the lookup as unanswered, and posts the due notice',
    async (status, retryable) => {
      const h = createHarness(new ChatLookupError(status, retryable));
      const result = await h.execute();

      expect(h.logged.join('\n')).toEqual(
        expect.stringContaining('spaces/placeholder'),
      );
      expect(h.logged.join('\n')).toEqual(
        expect.stringContaining(String(status)),
      );
      expect(h.commentOnTask).toHaveBeenCalledWith(
        issueUrl,
        'Interim reply due at 2026-12-18T13:00:00Z; no owner reply in the thread yet.',
      );
      expect(h.issueStatusRepository.updateIssueStatus).toHaveBeenCalled();
      expect(result.removed).toEqual([
        { issueUrl, threadKey: dueEntry.threadKey, reason: 'noticePosted' },
      ]);
      expect(h.pending()).toEqual([]);
    },
  );

  it.each([401, 403])(
    'rethrows HTTP %s lookup failures, keeps the entry pending, and logs visibly',
    async (status) => {
      const h = createHarness(new ChatLookupError(status, true));
      const result = await h.execute();

      expect(result.failed).toEqual([
        { issueUrl, threadKey: dueEntry.threadKey, reason: `HTTP ${status}` },
      ]);
      expect(h.logged.join('\n')).toEqual(
        expect.stringContaining('spaces/placeholder'),
      );
      expect(h.logged.join('\n')).toEqual(
        expect.stringContaining(String(status)),
      );
      expect(h.commentOnTask).not.toHaveBeenCalled();
      expect(h.pending()).toEqual([dueEntry]);
    },
  );

  it('does not post a due notice when an answered DM lookup returns HTTP 401', async () => {
    const h = createHarness(new ChatLookupError(401, true));

    await h.execute();

    expect(h.commentOnTask).not.toHaveBeenCalled();
    expect(h.pending()).toEqual([dueEntry]);
  });

  it('does not post a due notice when an answered DM lookup has no HTTP status', async () => {
    const h = createHarness(new ChatLookupError(null, true));

    const result = await h.execute();

    expect(result.failed).toEqual([
      {
        issueUrl,
        threadKey: dueEntry.threadKey,
        reason: 'transient transport failure',
      },
    ]);
    expect(h.commentOnTask).not.toHaveBeenCalled();
    expect(h.pending()).toEqual([dueEntry]);
  });

  it.each([408, 429, 500, 502, 503])(
    'keeps HTTP %s lookup failure pending',
    async (status) => {
      const h = createHarness(new ChatLookupError(status, true));
      const result = await h.execute();

      expect(result.failed).toEqual([
        { issueUrl, threadKey: dueEntry.threadKey, reason: `HTTP ${status}` },
      ]);
      expect(h.commentOnTask).not.toHaveBeenCalled();
      expect(h.pending()).toEqual([dueEntry]);
    },
  );
});
