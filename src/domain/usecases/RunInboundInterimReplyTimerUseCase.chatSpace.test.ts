import type { InboundInterimReplyPending } from '../entities/inboundMessage/InboundInterimReply';
import type { InboundThreadAnswer } from '../entities/inboundMessage/InboundThreadAnswer';
import type { InboundInterimReplyStateRepository } from './adapter-interfaces/InboundInterimReplyStateRepository';
import type { InboundIssueStatusRepository } from './adapter-interfaces/InboundIssueStatusRepository';
import type { InboundThreadAnswerRepository } from './adapter-interfaces/InboundThreadAnswerRepository';
import { RunInboundInterimReplyTimerUseCase } from './RunInboundInterimReplyTimerUseCase';

const dueAtIso = '2026-12-18T13:00:00Z';
const issueUrl = 'https://github.com/o/r/issues/12';
const dueCommentTemplate =
  'Interim reply due at {dueAtIso}; no owner reply in the thread yet.';
const reservation: InboundInterimReplyPending = {
  issueUrl,
  threadKey: 'spaces/X/threads/Z',
  receivedAtIso: '2026-12-18T10:00:00Z',
  dueAtIso,
};
const ownerReplyInOtherThreadOfX: InboundThreadAnswer = {
  threadKey: 'spaces/X/threads/T',
  answeredAtIso: '2026-12-18T10:30:00Z',
};
const ownerReplyInSpaceY: InboundThreadAnswer = {
  threadKey: 'spaces/Y/threads/T',
  answeredAtIso: '2026-12-18T10:30:00Z',
};

const harness = (args: {
  answers: InboundThreadAnswer[];
  spaceLookup?: (spaceName: string) => Promise<boolean>;
  withChatSpaceRepository?: boolean;
}) => {
  let pending: InboundInterimReplyPending[] = [reservation];
  const stateRepository: InboundInterimReplyStateRepository = {
    readPending: async () => [...pending],
    writePending: async (entries) => {
      pending = [...entries];
    },
    upsertPending: async () => undefined,
    markNoticePosted: async () => undefined,
    removePending: async (entries) => {
      pending = pending.filter(
        (entry) =>
          !entries.some(
            (removed) =>
              removed.issueUrl === entry.issueUrl &&
              removed.threadKey === entry.threadKey,
          ),
      );
    },
  };
  const answerRepository: InboundThreadAnswerRepository = {
    readAnswers: async () => [...args.answers],
    recordAnswer: async () => undefined,
  };
  const issueStatusRepository: InboundIssueStatusRepository = {
    readIssueStatus: async () => ({
      status: 'Awaiting Owner',
      isClosed: false,
    }),
    updateIssueStatus: async () => undefined,
  };
  const commentOnTask = jest.fn(async () => undefined);
  const isDirectMessageSpace = jest.fn(
    args.spaceLookup ?? (async (_spaceName: string) => false),
  );
  // Passed through a variable, not an object literal, so the test compiles
  // before the chatSpaceRepository dependency exists on the use case.
  const dependencies = {
    interimReplyStateRepository: stateRepository,
    threadAnswerRepository: answerRepository,
    issueStatusRepository,
    taskRepository: { commentOnTask },
    dueCommentTemplate,
    ...(args.withChatSpaceRepository === false
      ? {}
      : { chatSpaceRepository: { isDirectMessageSpace } }),
  };
  const useCase = new RunInboundInterimReplyTimerUseCase(dependencies);
  return {
    execute: () => useCase.execute({ nowIso: dueAtIso, dryRun: false }),
    commentOnTask,
    isDirectMessageSpace,
    pendingEntries: () => pending,
  };
};

describe('RunInboundInterimReplyTimerUseCase with chat space answers', () => {
  it('keeps the reservation unanswered when a thread answer in the same non-direct-message space is recorded', async () => {
    const h = harness({
      answers: [ownerReplyInOtherThreadOfX],
      spaceLookup: async () => false,
    });
    const result = await h.execute();
    expect(result.removed).toEqual([
      { issueUrl, threadKey: 'spaces/X/threads/Z', reason: 'noticePosted' },
    ]);
  });

  it('removes the thread-name reservation as answered when the same space is a direct message', async () => {
    const h = harness({
      answers: [ownerReplyInOtherThreadOfX],
      spaceLookup: async () => true,
    });
    const result = await h.execute();
    expect(h.isDirectMessageSpace).toHaveBeenCalledWith('spaces/X');
    expect(result.removed).toEqual([
      { issueUrl, threadKey: 'spaces/X/threads/Z', reason: 'answered' },
    ]);
  });

  it('does not look up the space when the stored thread answer is in a different space', async () => {
    const h = harness({
      answers: [ownerReplyInSpaceY],
      spaceLookup: async () => true,
    });
    const result = await h.execute();
    expect(h.isDirectMessageSpace).not.toHaveBeenCalled();
    expect(result.removed).toEqual([
      { issueUrl, threadKey: 'spaces/X/threads/Z', reason: 'noticePosted' },
    ]);
  });

  it('reports the entry as failed, retains it and posts no notice when the space lookup rejects', async () => {
    const h = harness({
      answers: [ownerReplyInOtherThreadOfX],
      spaceLookup: async () => {
        throw new Error('lookup unavailable');
      },
    });
    const result = await h.execute();
    expect(result.failed).toEqual([
      expect.objectContaining({
        issueUrl,
        threadKey: 'spaces/X/threads/Z',
        reason: expect.stringContaining('lookup unavailable'),
      }),
    ]);
    expect(result.removed).toEqual([]);
    expect(h.pendingEntries()).toEqual([reservation]);
    expect(h.commentOnTask).not.toHaveBeenCalled();
  });

  it('reports the entry as failed and posts no notice when the chat space repository is missing and the lookup is needed', async () => {
    const h = harness({
      answers: [ownerReplyInOtherThreadOfX],
      withChatSpaceRepository: false,
    });
    const result = await h.execute();
    expect(result.failed).toHaveLength(1);
    expect(result.removed).toEqual([]);
    expect(h.pendingEntries()).toEqual([reservation]);
    expect(h.commentOnTask).not.toHaveBeenCalled();
  });
});
