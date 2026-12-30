import http from 'node:http';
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
  jest.fn(async (_url: string, _init: RequestInit) => jsonResponse(status));

const fetchNeverAnswering = () =>
  jest.fn(
    (_url: string, init: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init.signal?.addEventListener('abort', () =>
          reject(new DOMException('aborted', 'AbortError')),
        );
      }),
  );

const isReferencedTimer = (timer: unknown): boolean =>
  typeof timer === 'object' &&
  timer !== null &&
  'hasRef' in timer &&
  typeof timer.hasRef === 'function' &&
  Reflect.apply(timer.hasRef, timer, []) === true;

const allLogText = (spy: jest.SpyInstance): string =>
  spy.mock.calls
    .map((call: unknown[]) => call.map(String).join(' '))
    .join('\n');

describe('HttpConsoleStatusChangeNotifier.notifyStatusChanged', () => {
  let errorSpy: jest.SpyInstance;
  let warnSpy: jest.SpyInstance;

  beforeEach(() => {
    errorSpy = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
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
    const [url, init] = fetchFunction.mock.calls[0] ?? ['', {}];
    expect(url).toBe(`${BASE_URL}/api/statuschange`);
    expect(init.method).toBe('POST');
    const body: unknown =
      typeof init.body === 'string' ? JSON.parse(init.body) : null;
    expect(body).toEqual({ urls: [ISSUE_URL] });
    expect(new Headers(init.headers).get('x-pv-token')).toBe(MADE_UP_TOKEN);
    expect(new Headers(init.headers).get('content-type')).toContain(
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
      { inTmuxConsoleBaseUrl: baseUrl, inTmuxConsoleToken: accessToken },
      { fetchFunction },
    );

    await notifier.notifyStatusChanged(ISSUE_URL);

    expect(fetchFunction).not.toHaveBeenCalled();
  });

  it.each([
    {
      name: 'base URL is missing',
      settings: { inTmuxConsoleToken: MADE_UP_TOKEN },
    },
    {
      name: 'only the legacy console access token is present',
      settings: { consoleAccessToken: MADE_UP_TOKEN },
    },
    {
      name: 'access token is missing',
      settings: { inTmuxConsoleBaseUrl: BASE_URL },
    },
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
    expect(errorSpy.mock.calls.length + warnSpy.mock.calls.length).toBe(0);
    await jest.advanceTimersByTimeAsync(1);

    await expect(pending).resolves.toBeUndefined();
    expect(errorSpy.mock.calls.length + warnSpy.mock.calls.length).toBe(1);
    expect(allLogText(errorSpy) + allLogText(warnSpy)).not.toContain(
      MADE_UP_TOKEN,
    );
  });

  it('keeps the 2 second timeout timer unreferenced so it never holds the process alive', async () => {
    const setTimeoutSpy = jest.spyOn(global, 'setTimeout');
    const notifier = new HttpConsoleStatusChangeNotifier(
      { baseUrl: BASE_URL, accessToken: MADE_UP_TOKEN },
      { fetchFunction: fetchReturning(202) },
    );

    await notifier.notifyStatusChanged(ISSUE_URL);

    const index = setTimeoutSpy.mock.calls.findIndex(
      (call) => call[1] === 2000,
    );
    expect(index).toBeGreaterThanOrEqual(0);
    const timer: unknown = setTimeoutSpy.mock.results[index]?.value;
    expect(isReferencedTimer(timer)).toBe(false);
  });

  it('resolves and logs when the connection is refused', async () => {
    const fetchFunction = jest.fn(
      async (_url: string, _init: RequestInit): Promise<Response> => {
        throw new TypeError('fetch failed', {
          cause: new Error('connect ECONNREFUSED 127.0.0.1:1'),
        });
      },
    );
    const notifier = new HttpConsoleStatusChangeNotifier(
      { baseUrl: BASE_URL, accessToken: MADE_UP_TOKEN },
      { fetchFunction },
    );

    await expect(
      notifier.notifyStatusChanged(ISSUE_URL),
    ).resolves.toBeUndefined();
    expect(errorSpy.mock.calls.length + warnSpy.mock.calls.length).toBe(1);
    expect(allLogText(errorSpy) + allLogText(warnSpy)).toContain(
      'ECONNREFUSED',
    );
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
  const received: {
    method?: string;
    url?: string;
    token?: string;
    body: string;
  }[] = [];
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
        const token = request.headers['x-pv-token'];
        received.push({
          method: request.method,
          url: request.url,
          token: typeof token === 'string' ? token : undefined,
          body,
        });
        respondWith(response);
      });
    });
    await new Promise<void>((resolve) =>
      server.listen(0, '127.0.0.1', resolve),
    );
    const address = server.address();
    if (address === null || typeof address === 'string') {
      throw new Error('loopback server has no port');
    }
    port = address.port;
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('delivers one request with the right path, token and body', async () => {
    const notifier = createConsoleStatusChangeNotifier({
      inTmuxConsoleBaseUrl: `http://127.0.0.1:${port}`,
      inTmuxConsoleToken: MADE_UP_TOKEN,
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
      inTmuxConsoleToken: MADE_UP_TOKEN,
    });
    const errorSpy = jest
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);
    const warnSpy = jest
      .spyOn(console, 'warn')
      .mockImplementation(() => undefined);
    const startedAt = Date.now();

    await notifier.notifyStatusChanged(ISSUE_URL);

    const elapsed = Date.now() - startedAt;
    expect(elapsed).toBeGreaterThanOrEqual(1900);
    expect(elapsed).toBeLessThan(4000);
    expect(allLogText(errorSpy) + allLogText(warnSpy)).not.toContain(
      MADE_UP_TOKEN,
    );
  });
});
