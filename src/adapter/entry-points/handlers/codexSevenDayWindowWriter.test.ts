import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  CodexRolloutRateLimitReadResult,
  CodexRolloutRateLimitRepository,
} from '../../../domain/usecases/adapter-interfaces/CodexRolloutRateLimitRepository';
import {
  resolveCodexHomeReferences,
  writeCodexSevenDayWindowStatus,
} from './codexSevenDayWindowWriter';

const NOW = new Date('2026-11-18T02:20:00.000Z');

const stubRepository = (
  resultByDirectory: Record<string, CodexRolloutRateLimitReadResult>,
): CodexRolloutRateLimitRepository & { calls: string[] } => {
  const calls: string[] = [];
  return {
    calls,
    readLatestSevenDayRateLimit: (directory: string) => {
      calls.push(directory);
      return (
        resultByDirectory[directory] ?? { observation: null, errorMessages: [] }
      );
    },
  };
};

describe('resolveCodexHomeReferences', () => {
  const cases: {
    name: string;
    codexHomeCandidates: string[] | null | undefined;
    codexHomeEnv: string | undefined;
    expected: { label: string; directory: string }[];
  }[] = [
    {
      name: 'resolves each configured candidate name relative to the home directory',
      codexHomeCandidates: ['.codex-a', 'work/.codex-b'],
      codexHomeEnv: '/opt/ignored',
      expected: [
        { label: '.codex-a', directory: '/home/u/.codex-a' },
        { label: 'work/.codex-b', directory: '/home/u/work/.codex-b' },
      ],
    },
    {
      name: 'uses CODEX_HOME when no candidate is configured',
      codexHomeCandidates: null,
      codexHomeEnv: '/opt/codex',
      expected: [{ label: 'codex', directory: '/opt/codex' }],
    },
    {
      name: 'uses the home .codex directory when no candidate and no CODEX_HOME are set',
      codexHomeCandidates: undefined,
      codexHomeEnv: undefined,
      expected: [{ label: '.codex', directory: '/home/u/.codex' }],
    },
    {
      name: 'treats an empty candidate list and an empty CODEX_HOME as unset',
      codexHomeCandidates: [],
      codexHomeEnv: '',
      expected: [{ label: '.codex', directory: '/home/u/.codex' }],
    },
  ];

  it.each(cases)('$name', ({ codexHomeCandidates, codexHomeEnv, expected }) => {
    expect(
      resolveCodexHomeReferences({
        codexHomeCandidates,
        codexHomeEnv,
        homeDirectory: '/home/u',
      }),
    ).toEqual(expected);
  });
});

describe('writeCodexSevenDayWindowStatus', () => {
  let dashboardDataDir: string;

  beforeEach(() => {
    dashboardDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-window-'));
  });

  afterEach(() => {
    fs.rmSync(dashboardDataDir, { recursive: true, force: true });
  });

  const readWritten = (): unknown => {
    const parsed: unknown = JSON.parse(
      fs.readFileSync(
        path.join(dashboardDataDir, 'codex-seven-day-window', 'acme.json'),
        'utf8',
      ),
    );
    return parsed;
  };

  it('writes an observed window per Codex home with its own capture time', () => {
    const repository = stubRepository({
      '/home/u/.codex-a': {
        observation: {
          capturedAt: '2026-11-18T02:16:17.179Z',
          usedPercent: 11,
          resetsAtEpochSeconds: 1795004568,
        },
        errorMessages: [],
      },
    });
    writeCodexSevenDayWindowStatus({
      dashboardDataDir,
      pjcode: 'acme',
      codexHomeCandidates: ['.codex-a'],
      codexHomeEnv: undefined,
      homeDirectory: '/home/u',
      now: NOW,
      repository,
      logError: () => undefined,
    });
    expect(readWritten()).toEqual({
      capturedAt: '2026-11-18T02:20:00.000Z',
      windows: [
        {
          codexHome: '.codex-a',
          state: 'observed',
          usedPercent: 11,
          resetsAtEpochSeconds: 1795004568,
          capturedAt: '2026-11-18T02:16:17.179Z',
          errorMessage: null,
        },
      ],
    });
  });

  it('writes an explicit no-data state when a home has no 7-day observation and no error', () => {
    const repository = stubRepository({});
    writeCodexSevenDayWindowStatus({
      dashboardDataDir,
      pjcode: 'acme',
      codexHomeCandidates: ['.codex-a'],
      codexHomeEnv: undefined,
      homeDirectory: '/home/u',
      now: NOW,
      repository,
      logError: () => undefined,
    });
    expect(readWritten()).toMatchObject({
      windows: [
        {
          codexHome: '.codex-a',
          state: 'no-data',
          usedPercent: null,
          resetsAtEpochSeconds: null,
          capturedAt: null,
          errorMessage: null,
        },
      ],
    });
  });

  it('writes an error state and logs every read error for a home', () => {
    const repository = stubRepository({
      '/home/u/.codex-a': {
        observation: null,
        errorMessages: ['rollout-x.jsonl: Unexpected end of JSON input'],
      },
    });
    const logged: string[] = [];
    writeCodexSevenDayWindowStatus({
      dashboardDataDir,
      pjcode: 'acme',
      codexHomeCandidates: ['.codex-a'],
      codexHomeEnv: undefined,
      homeDirectory: '/home/u',
      now: NOW,
      repository,
      logError: (message) => logged.push(message),
    });
    expect(readWritten()).toMatchObject({
      windows: [
        {
          codexHome: '.codex-a',
          state: 'error',
          usedPercent: null,
          resetsAtEpochSeconds: null,
          capturedAt: null,
          errorMessage: 'rollout-x.jsonl: Unexpected end of JSON input',
        },
      ],
    });
    expect(logged).toEqual([
      'Failed to read Codex rate limits for .codex-a: rollout-x.jsonl: Unexpected end of JSON input',
    ]);
  });

  it('keeps an observation and still logs the errors for the other rollouts', () => {
    const repository = stubRepository({
      '/home/u/.codex-a': {
        observation: {
          capturedAt: '2026-11-17T10:00:00.000Z',
          usedPercent: 5,
          resetsAtEpochSeconds: 1795004568,
        },
        errorMessages: ['rollout-bad.jsonl: bad'],
      },
    });
    const logged: string[] = [];
    writeCodexSevenDayWindowStatus({
      dashboardDataDir,
      pjcode: 'acme',
      codexHomeCandidates: ['.codex-a'],
      codexHomeEnv: undefined,
      homeDirectory: '/home/u',
      now: NOW,
      repository,
      logError: (message) => logged.push(message),
    });
    expect(readWritten()).toMatchObject({
      windows: [expect.objectContaining({ state: 'observed', usedPercent: 5 })],
    });
    expect(logged).toHaveLength(1);
  });

  const NOW_EPOCH_SECONDS = Math.floor(NOW.getTime() / 1000);

  const writePersistedWindowFile = (windows: unknown[]): void => {
    const directory = path.join(dashboardDataDir, 'codex-seven-day-window');
    fs.mkdirSync(directory, { recursive: true });
    fs.writeFileSync(
      path.join(directory, 'acme.json'),
      JSON.stringify({ capturedAt: '2026-11-18T02:10:00.000Z', windows }),
    );
  };

  const persistedObservedWindow = (overrides: {
    usedPercent: number;
    resetsAtEpochSeconds: number | null;
    capturedAt: string | null;
  }): unknown => ({
    codexHome: '.codex-a',
    state: 'observed',
    errorMessage: null,
    ...overrides,
  });

  it('keeps the persisted observation when the read finds none and no error', () => {
    const persisted = persistedObservedWindow({
      usedPercent: 100,
      resetsAtEpochSeconds: NOW_EPOCH_SECONDS + 3600,
      capturedAt: '2026-11-18T01:00:00.000Z',
    });
    writePersistedWindowFile([persisted]);
    writeCodexSevenDayWindowStatus({
      dashboardDataDir,
      pjcode: 'acme',
      codexHomeCandidates: ['.codex-a'],
      codexHomeEnv: undefined,
      homeDirectory: '/home/u',
      now: NOW,
      repository: stubRepository({}),
      logError: () => undefined,
    });
    expect(readWritten()).toEqual({
      capturedAt: '2026-11-18T02:20:00.000Z',
      windows: [persisted],
    });
  });

  it('replaces the persisted observation with a fresh observation', () => {
    writePersistedWindowFile([
      persistedObservedWindow({
        usedPercent: 100,
        resetsAtEpochSeconds: NOW_EPOCH_SECONDS + 3600,
        capturedAt: '2026-11-18T01:00:00.000Z',
      }),
    ]);
    const repository = stubRepository({
      '/home/u/.codex-a': {
        observation: {
          capturedAt: '2026-11-18T02:16:17.179Z',
          usedPercent: 11,
          resetsAtEpochSeconds: 1795004568,
        },
        errorMessages: [],
      },
    });
    writeCodexSevenDayWindowStatus({
      dashboardDataDir,
      pjcode: 'acme',
      codexHomeCandidates: ['.codex-a'],
      codexHomeEnv: undefined,
      homeDirectory: '/home/u',
      now: NOW,
      repository,
      logError: () => undefined,
    });
    expect(readWritten()).toEqual({
      capturedAt: '2026-11-18T02:20:00.000Z',
      windows: [
        {
          codexHome: '.codex-a',
          state: 'observed',
          usedPercent: 11,
          resetsAtEpochSeconds: 1795004568,
          capturedAt: '2026-11-18T02:16:17.179Z',
          errorMessage: null,
        },
      ],
    });
  });

  it.each([
    {
      name: 'shows the usage limit with an unknown reset when no observation was persisted',
      persisted: null,
      expected: {
        codexHome: '.codex-a',
        state: 'observed',
        usedPercent: 100,
        resetsAtEpochSeconds: null,
        capturedAt: null,
        errorMessage: null,
      },
    },
    {
      name: 'keeps a persisted observation whose reset is still ahead',
      persisted: persistedObservedWindow({
        usedPercent: 100,
        resetsAtEpochSeconds: NOW_EPOCH_SECONDS + 3600,
        capturedAt: '2026-11-18T01:00:00.000Z',
      }),
      expected: persistedObservedWindow({
        usedPercent: 100,
        resetsAtEpochSeconds: NOW_EPOCH_SECONDS + 3600,
        capturedAt: '2026-11-18T01:00:00.000Z',
      }),
    },
    {
      name: 'keeps a persisted observation whose reset has passed, rendered as 0',
      persisted: persistedObservedWindow({
        usedPercent: 40,
        resetsAtEpochSeconds: NOW_EPOCH_SECONDS - 60,
        capturedAt: '2026-11-11T01:00:00.000Z',
      }),
      expected: persistedObservedWindow({
        usedPercent: 40,
        resetsAtEpochSeconds: NOW_EPOCH_SECONDS - 60,
        capturedAt: '2026-11-11T01:00:00.000Z',
      }),
    },
  ])(
    '$name when the newest rollout reports usage_limit_exceeded and no observation exists',
    ({ persisted, expected }) => {
      if (persisted !== null) {
        writePersistedWindowFile([persisted]);
      }
      const repository = stubRepository({
        '/home/u/.codex-a': {
          observation: null,
          errorMessages: [],
          usageLimitReached: true,
        },
      });
      writeCodexSevenDayWindowStatus({
        dashboardDataDir,
        pjcode: 'acme',
        codexHomeCandidates: ['.codex-a'],
        codexHomeEnv: undefined,
        homeDirectory: '/home/u',
        now: NOW,
        repository,
        logError: () => undefined,
      });
      expect(readWritten()).toEqual({
        capturedAt: '2026-11-18T02:20:00.000Z',
        windows: [expected],
      });
    },
  );

  it('shows the usage limit with the reset time reported by Codex', () => {
    const resetEpochSeconds = NOW_EPOCH_SECONDS + 86400;
    const repository = stubRepository({
      '/home/u/.codex-a': {
        observation: null,
        errorMessages: [],
        usageLimitReached: true,
        usageLimitResetsAtEpochSeconds: resetEpochSeconds,
      },
    });
    writeCodexSevenDayWindowStatus({
      dashboardDataDir,
      pjcode: 'acme',
      codexHomeCandidates: ['.codex-a'],
      codexHomeEnv: undefined,
      homeDirectory: '/home/u',
      now: NOW,
      repository,
      logError: () => undefined,
    });
    expect(readWritten()).toEqual({
      capturedAt: '2026-11-18T02:20:00.000Z',
      windows: [
        {
          codexHome: '.codex-a',
          state: 'observed',
          usedPercent: 100,
          resetsAtEpochSeconds: resetEpochSeconds,
          capturedAt: null,
          errorMessage: null,
        },
      ],
    });
  });

  it('does not carry an earlier at-limit placeholder forward once no limit is reported', () => {
    writePersistedWindowFile([
      persistedObservedWindow({
        usedPercent: 100,
        resetsAtEpochSeconds: null,
        capturedAt: null,
      }),
    ]);
    writeCodexSevenDayWindowStatus({
      dashboardDataDir,
      pjcode: 'acme',
      codexHomeCandidates: ['.codex-a'],
      codexHomeEnv: undefined,
      homeDirectory: '/home/u',
      now: NOW,
      repository: stubRepository({}),
      logError: () => undefined,
    });
    expect(readWritten()).toEqual({
      capturedAt: '2026-11-18T02:20:00.000Z',
      windows: [
        {
          codexHome: '.codex-a',
          state: 'no-data',
          usedPercent: null,
          resetsAtEpochSeconds: null,
          capturedAt: null,
          errorMessage: null,
        },
      ],
    });
  });

  it('logs an unreadable persisted file and rewrites it from the current read', () => {
    const directory = path.join(dashboardDataDir, 'codex-seven-day-window');
    fs.mkdirSync(directory, { recursive: true });
    fs.writeFileSync(path.join(directory, 'acme.json'), '{"windows":[');
    const logged: string[] = [];
    writeCodexSevenDayWindowStatus({
      dashboardDataDir,
      pjcode: 'acme',
      codexHomeCandidates: ['.codex-a'],
      codexHomeEnv: undefined,
      homeDirectory: '/home/u',
      now: NOW,
      repository: stubRepository({}),
      logError: (message) => logged.push(message),
    });
    expect(logged).toHaveLength(1);
    expect(logged[0]).toContain('persisted Codex rate limits');
    expect(readWritten()).toEqual({
      capturedAt: '2026-11-18T02:20:00.000Z',
      windows: [
        {
          codexHome: '.codex-a',
          state: 'no-data',
          usedPercent: null,
          resetsAtEpochSeconds: null,
          capturedAt: null,
          errorMessage: null,
        },
      ],
    });
  });

  it('does not read or write anything when the dashboard data directory is not configured', () => {
    const repository = stubRepository({});
    writeCodexSevenDayWindowStatus({
      dashboardDataDir: null,
      pjcode: 'acme',
      codexHomeCandidates: ['.codex-a'],
      codexHomeEnv: undefined,
      homeDirectory: '/home/u',
      now: NOW,
      repository,
      logError: () => undefined,
    });
    expect(repository.calls).toEqual([]);
    expect(fs.readdirSync(dashboardDataDir)).toEqual([]);
  });
});
