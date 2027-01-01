import { WorkerSessionFailureStreak } from '../entities/WorkerSessionFailureStreak';
import { failureCycleBoundaryAt } from './countConsecutiveDispatchFailures';
import { WorkerSessionFailureStreakRepository } from './adapter-interfaces/WorkerSessionFailureStreakRepository';
import { WorkerSessionLogRepository } from './adapter-interfaces/WorkerSessionLogRepository';
import {
  WORKER_SESSION_CONSECUTIVE_FAILURE_THRESHOLD,
  WorkerSessionEndClassifyUseCase,
} from './WorkerSessionEndClassifyUseCase';

const issueUrl = 'https://github.com/owner/repo/issues/999';
const sessionLogFilePath = '/logs/aw/worker-session-999.log';

const apiErrorLine = (apiErrorStatus: number, text: string): string =>
  `{"type":"result","is_error":true,"api_error_status":${apiErrorStatus},"terminal_reason":"api_error","result":"${text}"}`;

const logWith = (lines: string[]) => ({
  readLines: async () => ({ outcome: 'read' as const, lines }),
});

const streakRepositoryWith = (stored: WorkerSessionFailureStreak | null) => {
  const saved: WorkerSessionFailureStreak[] = [];
  const repository: WorkerSessionFailureStreakRepository = {
    findByIssueUrl: async () => stored,
    save: async (_url, streak) => {
      saved.push(streak);
    },
    deleteByIssueUrl: async () => undefined,
  };
  return { repository, saved };
};

const classify = async (params: {
  lines: string[];
  stored: WorkerSessionFailureStreak | null;
  boundaryAt?: Date | null;
}) => {
  const { repository, saved } = streakRepositoryWith(params.stored);
  const logRepository: WorkerSessionLogRepository = logWith(params.lines);
  const result = await new WorkerSessionEndClassifyUseCase(
    logRepository,
    repository,
  ).run({
    issueUrl,
    sessionLogFilePath,
    sessionWasResumed: false,
    missingAgentNameReported: false,
    failureStreakBoundaryAt: params.boundaryAt ?? null,
  });
  return { result, saved };
};

describe('an end with api_error_status 429 never counts as a task failure', () => {
  it.each([
    "You've hit your weekly limit · resets Sep 21, 10pm (UTC)",
    'API Error: something the classifier has never seen before',
    'API Error: 429 Session Limit reached for this organization',
  ])('does not count, whatever the text "%s"', async (text) => {
    const { result, saved } = await classify({
      lines: [apiErrorLine(429, text)],
      stored: { terminalReason: 'api_error', consecutiveFailureCount: 2 },
    });
    expect(result.rateLimitRejected).toBe(true);
    expect(result.moveToFailedPreparation).toBe(false);
    expect(saved).toEqual([]);
  });

  it('still reports the api_error ending so the next dispatch leaves the failed token', async () => {
    const { result } = await classify({
      lines: [apiErrorLine(429, 'API Error: unknown')],
      stored: null,
    });
    expect(result.apiErrorEnded).toBe(true);
  });
});

describe('an api_error ending without status 429 is a counted failure', () => {
  it('counts it and reports the api_error ending', async () => {
    const { result, saved } = await classify({
      lines: [apiErrorLine(500, 'API Error: 500 Internal server error')],
      stored: null,
    });
    expect(result.rateLimitRejected).toBe(false);
    expect(result.apiErrorEnded).toBe(true);
    expect(saved.map((streak) => streak.consecutiveFailureCount)).toEqual([1]);
  });

  it('moves to Failed Preparation at the threshold', async () => {
    const { result } = await classify({
      lines: [apiErrorLine(500, 'API Error: 500 Internal server error')],
      stored: {
        terminalReason: 'api_error',
        consecutiveFailureCount:
          WORKER_SESSION_CONSECUTIVE_FAILURE_THRESHOLD - 1,
      },
    });
    expect(result.moveToFailedPreparation).toBe(true);
  });
});

describe('the failure streak restarts after a boundary comment', () => {
  const stored: WorkerSessionFailureStreak = {
    terminalReason: 'api_error',
    consecutiveFailureCount: WORKER_SESSION_CONSECUTIVE_FAILURE_THRESHOLD - 1,
    lastFailureAtEpochMs: Date.parse('2026-12-29T01:00:00Z'),
  };
  const lines = [apiErrorLine(500, 'API Error: 500 Internal server error')];

  it('does not move when an owner comment or progress report came after the last counted failure', async () => {
    const { result, saved } = await classify({
      lines,
      stored,
      boundaryAt: new Date('2026-12-29T02:00:00Z'),
    });
    expect(result.moveToFailedPreparation).toBe(false);
    expect(saved.map((streak) => streak.consecutiveFailureCount)).toEqual([1]);
  });

  it('keeps the streak when the boundary is older than the last counted failure', async () => {
    const { result } = await classify({
      lines,
      stored,
      boundaryAt: new Date('2026-12-29T00:30:00Z'),
    });
    expect(result.moveToFailedPreparation).toBe(true);
  });

  it('keeps the streak when there is no boundary', async () => {
    const { result } = await classify({ lines, stored, boundaryAt: null });
    expect(result.moveToFailedPreparation).toBe(true);
  });
});

describe('a streak saved before the failure timestamp existed', () => {
  it('restarts the count when a boundary exists, because its age cannot be proven', async () => {
    const { result, saved } = await classify({
      lines: [apiErrorLine(500, 'API Error: 500 Internal server error')],
      stored: {
        terminalReason: 'api_error',
        consecutiveFailureCount:
          WORKER_SESSION_CONSECUTIVE_FAILURE_THRESHOLD - 1,
      },
      boundaryAt: new Date('2026-12-29T02:00:00Z'),
    });
    expect(result.moveToFailedPreparation).toBe(false);
    expect(saved.map((streak) => streak.consecutiveFailureCount)).toEqual([1]);
  });
});

describe('a console return to Awaiting Workspace restarts the streak at 1', () => {
  it('drops the streak saved before the return and counts the next failure as the first', async () => {
    const boundaryAt = failureCycleBoundaryAt({
      comments: [
        {
          author: 'bot',
          content:
            'Preparation moved to Failed Preparation after reaching the consecutive failure threshold.',
          createdAt: new Date('2026-12-29T00:00:00Z'),
        },
        {
          author: 'owner',
          content:
            '{"openedToActionMs":142,"action":"set_status","value":"Awaiting Workspace"}<!-- tdpm-console-elapsed-time -->',
          createdAt: new Date('2026-12-29T02:00:00Z'),
        },
      ],
      isTrustedAuthor: (author) => author === 'bot' || author === 'owner',
      latestReopenedAt: null,
    });
    const { result, saved } = await classify({
      lines: [apiErrorLine(500, 'API Error: 500 Internal server error')],
      stored: {
        terminalReason: 'api_error',
        consecutiveFailureCount:
          WORKER_SESSION_CONSECUTIVE_FAILURE_THRESHOLD - 1,
        lastFailureAtEpochMs: Date.parse('2026-12-29T01:30:00Z'),
      },
      boundaryAt,
    });
    expect(result.moveToFailedPreparation).toBe(false);
    expect(saved.map((streak) => streak.consecutiveFailureCount)).toEqual([1]);
  });
});

describe('the failure streak restarts after the move to Failed Preparation is carried out', () => {
  it('counts the first failure after a comment-less resumption as 1', async () => {
    const streaks = new Map<string, WorkerSessionFailureStreak>();
    const repository: WorkerSessionFailureStreakRepository = {
      findByIssueUrl: async (url) => streaks.get(url) ?? null,
      save: async (url, streak) => {
        streaks.set(url, { ...streak });
      },
      deleteByIssueUrl: async (url) => {
        streaks.delete(url);
      },
    };
    const useCase = new WorkerSessionEndClassifyUseCase(
      {
        readLines: async () => ({
          outcome: 'read' as const,
          lines: [apiErrorLine(500, 'API Error: 500 Internal server error')],
        }),
      },
      repository,
    );
    const boundaryAt = new Date('2026-12-29T00:00:00Z');
    const runOnce = () =>
      useCase.run({
        issueUrl,
        sessionLogFilePath,
        sessionWasResumed: false,
        missingAgentNameReported: false,
        failureStreakBoundaryAt: boundaryAt,
      });
    const moves: boolean[] = [];
    for (
      let failure = 1;
      failure <= WORKER_SESSION_CONSECUTIVE_FAILURE_THRESHOLD;
      failure += 1
    ) {
      moves.push((await runOnce()).moveToFailedPreparation);
    }
    expect(moves[moves.length - 1]).toBe(true);
    expect(streaks.get(issueUrl)?.consecutiveFailureCount).toBe(
      WORKER_SESSION_CONSECUTIVE_FAILURE_THRESHOLD,
    );
    // The classifier only decides the move. The reset runs in the step that
    // performs the move, after its status update succeeds.
    await repository.deleteByIssueUrl(issueUrl);
    const afterResumption = await runOnce();
    expect(afterResumption.moveToFailedPreparation).toBe(false);
    expect(streaks.get(issueUrl)?.consecutiveFailureCount).toBe(1);
  });
});
