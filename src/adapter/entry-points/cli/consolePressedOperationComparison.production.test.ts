import { program } from './index';
import {
  cases,
  consoleToken,
  createDirectory,
  fakeGitHub,
  fs,
  mockCapturedOptions,
  queued,
  scenarios,
  setEnvironment,
  sleep,
  writeConfig,
} from './consolePressedOperationComparison.production.testHarness';

jest.mock('../console/inTmuxByHumanListRefresher', () => {
  const actual: Record<string, unknown> = jest.requireActual(
    '../console/inTmuxByHumanListRefresher',
  );
  return { ...actual, startInTmuxByHumanListRefresher: jest.fn() };
});
jest.mock('../handlers/consoleAgentCommentWake', () => ({
  startConsoleAgentCommentWake: jest.fn(() => async () => undefined),
}));
jest.mock('../console/webServer', () => {
  const actual: Record<string, unknown> = jest.requireActual(
    '../console/webServer',
  );
  return {
    ...actual,
    startWebServer: async (
      options: Parameters<
        typeof import('../console/webServer').startWebServer
      >[0],
    ) => {
      mockCapturedOptions.push(options);
    },
  };
});

const { startWebServer, stopWebServer } = jest.requireActual<
  typeof import('../console/webServer')
>('../console/webServer');

describe('console pressed operation comparison production assembly', () => {
  const originalEnv = process.env;
  const originalFetch = global.fetch;
  let directory: string;

  beforeEach(() => {
    directory = createDirectory();
    mockCapturedOptions.length = 0;
  });

  afterEach(() => {
    process.env = originalEnv;
    global.fetch = originalFetch;
    jest.restoreAllMocks();
    fs.rmSync(directory, { recursive: true, force: true });
  });

  it.each(cases)(
    '$kind, $limited rate limited: $outcome',
    async ({ kind, limited, live, seen, seenValue, writes, records }) => {
      const configFilePath = writeConfig(directory);
      setEnvironment(originalEnv, directory);
      const github = fakeGitHub();
      github.limitedReads = limited === 'every request';
      global.fetch = async (input, init) => {
        const request = new Request(input, init);
        return request.url.startsWith('https://api.github.com/')
          ? github.answer(request)
          : originalFetch(input, init);
      };
      const timers = jest.spyOn(global, 'setInterval');
      await program.parseAsync([
        'node',
        'test',
        'serveWeb',
        '--configFilePath',
        configFilePath,
        '--dashboardProjectNames',
        'example',
      ]);
      const resendWrites = timers.mock.calls.filter(
        ([, delay]) => delay === 30_000,
      );
      const server = await startWebServer({
        ...mockCapturedOptions[0],
        pressedOperationResendIntervalMs: 20,
        port: 0,
        warmIssueCachesAtStart: false,
      });
      try {
        const address = server.address();
        if (address === null || typeof address === 'string') {
          throw new Error('server is not listening');
        }
        const scenario = scenarios[kind];
        const accepted = await originalFetch(
          `http://127.0.0.1:${address.port}${scenario.path}?k=${consoleToken}`,
          {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              ...scenario.request,
              ...(seen ? { [scenario.seenKey]: seenValue } : {}),
            }),
          },
        );
        expect(await accepted.json()).toEqual({ ok: true, queued: true });
        expect(queued(directory)).toBe(1);
        const sentBeforeReset = github.requests.length;
        await sleep(100);
        expect(github.requests.length).toBe(sentBeforeReset);
        github.live = live;
        github.limited = false;
        await sleep(2_100);
        for (
          let attempt = 0;
          attempt < 100 && queued(directory) > 0;
          attempt++
        ) {
          for (const [resend] of resendWrites) {
            if (typeof resend === 'function') resend();
          }
          await sleep(50);
        }
        expect({
          queued: queued(directory),
          writes: github.writes.length,
          records: github.records.length,
        }).toEqual({ queued: 0, writes, records });
      } catch (error) {
        process.stdout.write(`${github.requests.join('\n')}\n`);
        throw error;
      } finally {
        await stopWebServer(server);
      }
    },
  );
});
