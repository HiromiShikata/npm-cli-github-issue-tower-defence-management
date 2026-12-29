import http from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  HttpConsoleStatusChangeNotifier,
  createConsoleStatusChangeNotifier,
} from './HttpConsoleStatusChangeNotifier';

const MADE_UP_TOKEN = 'made-up-token-0123456789';
const BASE_URL = 'https://console.example.test';
const ISSUE_URL = 'https://github.com/acme/widgets/issues/7';

const jsonResponse = (status: number): Response =>
  new Response(status === 202 ? null : '{}', { status });

const fetchReturning = (status: number) =>
  jest.fn<Promise<Response>, [string, RequestInit]>(async () =>
    jsonResponse(status),
  );

const fetchNeverAnswering = () =>
  jest.fn<Promise<Response>, [string, RequestInit]>(
    (_url, init) =>
      new Promise<Response>((_resolve, reject) => {
        init.signal?.addEventListener('abort', () =>
          reject(new DOMException('aborted', 'AbortError')),
        );
      }),
  );

const allLogText = (spy: jest.SpyInstance): string =>
  spy.mock.calls.map((call: unknown[]) => call.map(String).join(' ')).join('\n');

describe('HttpConsoleStatusChangeNotifier.notifyStatusChanged', () => {
  let errorSpy: jest.SpyInstance;
  let warnSpy: jest.SpyInstance;
  let logSpy: jest.SpyInstance;

  beforeEach(() => {
    errorSpy = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    logSpy = jest.spyOn(console, 'log').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

  it('sends exactly one POST with the issue URL in the body and the token in a header', async () => {
    const fetchFunction = fetchReturning(202);
    const notifier = new HttpConsoleStatusChangeNotifier(
      { baseUrl: BASE_URL, accessToken: MADE_UP_TOKEN },
      { fetchFunction },
    );

    await notifier.notifyStatusChanged(ISSUE_URL);

    expect(fetchFunction).toHaveBeenCalledTimes(1);
    const [url, init] = fetchFunction.mock.calls[0] ?? [];
    expect(url).toBe(`${BASE_URL}/api/statuschange`);
    expect(init?.method).toBe('POST');
    expect(JSON.parse(String(init?.body))).toEqual({ urls: [ISSUE_URL] });
    expect(new Headers(init?.headers).get('x-pv-token')).toBe(MADE_UP_TOKEN);
    expect(new Headers(init?.headers).get('content-type')).toContain(
      'application/json',
    );
    expect(allLogText(errorSpy) + allLogText(warnSpy)).not.toContain(
      MADE_UP_TOKEN,
    );
  });

  it.each([
    { name: 'base URL is empty', baseUrl: '', accessToken: MADE_UP_TOKEN },
    { name: 'access token is empty', baseUrl: BASE_URL, accessToken: '' },
  ])('sends nothing when the $name', async ({ baseUrl, accessToken }) => {
    const fetchFunction = fetchReturning(202);
    const notifier = createConsoleStatusChangeNotifier(
      { inTmuxConsoleBaseUrl: baseUrl, consoleAccessToken: accessToken },
      { fetchFunction },
    );

    await notifier.notifyStatusChanged(ISSUE_URL);

    expect(fetchFunction).not.toHaveBeenCalled();
  });

  it.each([
    { name: 'base URL is missing', settings: { consoleAccessToken: MADE_UP_TOKEN } },
    { name: 'access token is missing', settings: { inTmuxConsoleBaseUrl: BASE_URL } },
    { name: 'both are missing', settings: {} },
  ])('sends nothing when the $name', async ({ settings }) => {
    const fetchFunction = fetchReturning(202);
    const notifier = createConsoleStatusChangeNotifier(settings, {
      fetchFunction,
    });

    await notifier.notifyStatusChanged(ISSUE_URL);

    expect(fetchFunction).not.toHaveBeenCalled();
  });

  it('resolves, logs once without the token, and does not throw when the console never answers within the timeout', async () => {
    jest.useFakeTimers();
    const fetchFunction = fetchNeverAnswering();
    const notifier = new HttpConsoleStatusChangeNotifier(
      { baseUrl: BASE_URL, accessToken: MADE_UP_TOKEN },
      { fetchFunction },
    );

    const pending = notifier.notifyStatusChanged(ISSUE_URL);
    await jest.advanceTimersByTimeAsync(1999);
    const beforeTimeout = errorSpy.mock.calls.length + warnSpy.mock.calls.length;
    expect(beforeTimeout).toBe(0);
    await jest.advanceTimersByTimeAsync(1);

    await expect(pending).resolves.toBeUndefined();
    expect(errorSpy.mock.calls.length + warnSpy.mock.calls.length).toBe(1);
    expect(allLogText(errorSpy) + allLogText(warnSpy)).not.toContain(
      MADE_UP_TOKEN,
    );
  });

  it('keeps the timeout timer unreferenced so it never holds the process alive', async () => {
    const timers: NodeJS.Timeout[] = [];
    const realSetTimeout = global.setTimeout;
    jest.spyOn(global, 'setTimeout').mockImplementation(((
      handler: (...args: unknown[]) => void,
      milliseconds?: number,
      ...args: unknown[]
    ) => {
      const timer = realSetTimeout(handler, milliseconds, ...args);
      if (milliseconds === 2000) {
        timers.push(timer);
      }
      return timer;
    }) as typeof setTimeout);
    const notifier = new HttpConsoleStatusChangeNotifier(
      { baseUrl: BASE_URL, accessToken: MADE_UP_TOKEN },
      { fetchFunction: fetchReturning(202) },
    );

    await notifier.notifyStatusChanged(ISSUE_URL);

    expect(timers.length).toBe(1);
    expect(timers[0]?.hasRef()).toBe(false);
  });

  it('resolves and logs when the connection is refused', async () => {
    const fetchFunction = jest.fn<Promise<Response>, [string, RequestInit]>(
      async () => {
        throw new TypeError('fetch failed: connect ECONNREFUSED 127.0.0.1:1');
      },
    );
    const notifier = new HttpConsoleStatusChangeNotifier(
      { baseUrl: BASE_URL, accessToken: MADE_UP_TOKEN },
      { fetchFunction },
    );

    await expect(notifier.notifyStatusChanged(ISSUE_URL)).resolves.toBeUndefined();
    expect(errorSpy.mock.calls.length + warnSpy.mock.calls.length).toBe(1);
    expect(allLogText(errorSpy) + allLogText(warnSpy)).toContain('ECONNREFUSED');
    expect(allLogText(errorSpy) + allLogText(warnSpy)).not.toContain(
      MADE_UP_TOKEN,
    );
  });

  it.each([
    { status: 404, reason: 'older server without the endpoint' },
    { status: 500, reason: 'server error' },
  ])(
    'resolves and logs HTTP $status ($reason) without the token',
    async ({ status }) => {
      const notifier = new HttpConsoleStatusChangeNotifier(
        { baseUrl: BASE_URL, accessToken: MADE_UP_TOKEN },
        { fetchFunction: fetchReturning(status) },
      );

      await expect(
        notifier.notifyStatusChanged(ISSUE_URL),
      ).resolves.toBeUndefined();
      const logged = allLogText(errorSpy) + allLogText(warnSpy);
      expect(logged).toContain(String(status));
      expect(logged).not.toContain(MADE_UP_TOKEN);
    },
  );
});

describe('HttpConsoleStatusChangeNotifier against a loopback HTTP server', () => {
  let server: http.Server;
  let port: number;
  const received: { method?: string; url?: string; token?: string; body: string }[] = [];
  let respondWith: (response: http.ServerResponse) => void;

  beforeEach(async () => {
    received.length = 0;
    respondWith = (response) => {
      response.writeHead(202);
      response.end();
    };
    server = http.createServer((request, response) => {
      let body = '';
      request.on('data', (chunk: Buffer) => {
        body += chunk.toString('utf8');
      });
      request.on('end', () => {
        received.push({
          method: request.method,
          url: request.url,
          token: request.headers['x-pv-token'] as string | undefined,
          body,
        });
        respondWith(response);
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    port = (server.address() as AddressInfo).port;
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('delivers one request with the right path, token and body', async () => {
    const notifier = createConsoleStatusChangeNotifier({
      inTmuxConsoleBaseUrl: `http://127.0.0.1:${port}`,
      consoleAccessToken: MADE_UP_TOKEN,
    });

    await notifier.notifyStatusChanged(ISSUE_URL);

    expect(received).toEqual([
      {
        method: 'POST',
        url: '/api/statuschange',
        token: MADE_UP_TOKEN,
        body: JSON.stringify({ urls: [ISSUE_URL] }),
      },
    ]);
  });

  it('abandons a server that never answers after 2 seconds and returns', async () => {
    respondWith = () => undefined;
    const notifier = createConsoleStatusChangeNotifier({
      inTmuxConsoleBaseUrl: `http://127.0.0.1:${port}`,
      consoleAccessToken: MADE_UP_TOKEN,
    });
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    const startedAt = Date.now();

    await notifier.notifyStatusChanged(ISSUE_URL);

    const elapsed = Date.now() - startedAt;
    expect(elapsed).toBeGreaterThanOrEqual(1900);
    expect(elapsed).toBeLessThan(2600);
    expect(allLogText(errorSpy) + allLogText(warnSpy)).not.toContain(
      MADE_UP_TOKEN,
    );
  });
});
