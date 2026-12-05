type HeldRequest = {
  requestUrl: string;
  resolve: (response: unknown) => void;
};

type Transport = {
  fetch: jest.Mock;
  started: string[];
  queued: string[];
  activeCount: () => number;
  releasePath: (path: string) => void;
  releaseUrl: (fragment: string) => void;
};

const flushMicrotasks = async (): Promise<void> => {
  for (let count = 0; count < 80; count += 1) await Promise.resolve();
};

const createTransport = (): Transport => {
  const active = new Set<HeldRequest>();
  const waiting: HeldRequest[] = [];
  const started: string[] = [];
  const queued: string[] = [];
  const responseFor = (requestUrl: string): unknown => {
    const path = new URL(requestUrl, 'https://console.test').pathname;
    if (path === '/api/itembody') {
      return {
        body: '![image](https://github.com/user-attachments/assets/image)',
      };
    }
    if (path === '/api/comments') return { comments: [] };
    if (path === '/api/img') return {};
    return {
      state: 'open',
      merged: false,
      isPullRequest: false,
      title: 'title',
    };
  };
  const start = (held: HeldRequest): void => {
    active.add(held);
    started.push(held.requestUrl);
  };
  const startWaiting = (): void => {
    while (active.size < 6 && waiting.length > 0) {
      const next = waiting.shift();
      if (next !== undefined) start(next);
    }
  };
  const fetch = jest.fn((input: RequestInfo | URL): Promise<unknown> => {
    const requestUrl = String(input);
    return new Promise((resolve) => {
      const held = { requestUrl, resolve };
      if (active.size < 6) start(held);
      else {
        waiting.push(held);
        queued.push(requestUrl);
      }
    });
  });
  const releaseRequest = (held: HeldRequest): void => {
    active.delete(held);
    held.resolve({
      ok: true,
      status: 200,
      json: async () => responseFor(held.requestUrl),
      blob: async () => new Blob(['image']),
    });
    startWaiting();
  };
  const releasePath = (path: string): void => {
    const held = Array.from(active).find(
      (request) =>
        new URL(request.requestUrl, 'https://console.test').pathname === path,
    );
    if (held !== undefined) releaseRequest(held);
  };
  const releaseUrl = (fragment: string): void => {
    const held = Array.from(active).find((request) =>
      request.requestUrl.includes(fragment),
    );
    if (held !== undefined) releaseRequest(held);
  };
  return {
    fetch,
    started,
    queued,
    activeCount: () => active.size,
    releasePath,
    releaseUrl,
  };
};

const isBackgroundDetailRequest = (
  requestUrl: string,
  openedUrl: string,
): boolean => {
  const path = new URL(requestUrl, 'https://console.test').pathname;
  return (
    (path === '/api/itembody' || path === '/api/comments') &&
    !requestUrl.includes(encodeURIComponent(openedUrl))
  );
};

const listPayload = (count: number): unknown => ({
  items: Array.from({ length: count }, (_, index) => ({
    url: `https://github.com/o/r/issues/${index + 1}`,
    isPr: false,
    updatedAt: `2026-12-05T00:00:${String(index).padStart(2, '0')}.000Z`,
  })),
});

describe('opened console detail request priority', () => {
  beforeEach(() => {
    jest.resetModules();
    localStorage.clear();
  });

  it('starts foreground body and comments requests despite saturated background traffic', async () => {
    const transport = createTransport();
    global.fetch = transport.fetch as unknown as typeof fetch;
    let enqueueConsoleItemDetailPrefetch!: (payload: unknown) => void;
    let createConsoleApiClient!: (options?: Record<string, unknown>) => {
      fetchItemBody: (url: string) => Promise<string>;
      fetchComments: (url: string) => Promise<unknown>;
    };
    jest.isolateModules(() => {
      ({
        enqueueConsoleItemDetailPrefetch,
      } = require('./consoleItemDetailPrefetch'));
      ({ createConsoleApiClient } = require('./consoleApi'));
    });
    enqueueConsoleItemDetailPrefetch(listPayload(12));
    await flushMicrotasks();
    for (let count = 0; count < 4; count += 1)
      transport.releasePath('/api/itembody');
    await flushMicrotasks();
    for (let count = 0; count < 4; count += 1)
      transport.releasePath('/api/comments');
    await flushMicrotasks();
    for (let count = 0; count < 8; count += 1) {
      transport.releasePath('/api/issuetitle');
      await flushMicrotasks();
    }
    const openedUrl = 'https://github.com/o/r/issues/12';
    const client = createConsoleApiClient();
    void client.fetchItemBody(openedUrl);
    void client.fetchComments(openedUrl);
    await flushMicrotasks();
    const encodedOpenedUrl = encodeURIComponent(openedUrl);
    const foregroundStarted = transport.started
      .filter((url) => url.includes(encodedOpenedUrl))
      .map((url) => new URL(url, 'https://console.test').pathname);
    try {
      expect({
        foregroundStarted,
        started: transport.started,
        queued: transport.queued,
      }).toEqual(
        expect.objectContaining({
          foregroundStarted: expect.arrayContaining([
            '/api/itembody',
            '/api/comments',
          ]),
        }),
      );
      expect(
        transport.activeCount() - foregroundStarted.length,
      ).toBeLessThanOrEqual(2);
    } finally {
      for (let count = 0; count < 30; count += 1) {
        transport.releasePath('/api/itembody');
        transport.releasePath('/api/comments');
        transport.releasePath('/api/issuetitle');
        transport.releasePath('/api/img');
      }
      await flushMicrotasks();
    }
  });

  it('allows queued background detail requests to resume after foreground reads settle', async () => {
    const transport = createTransport();
    global.fetch = transport.fetch as unknown as typeof fetch;
    let enqueueConsoleItemDetailPrefetch!: (payload: unknown) => void;
    let createConsoleApiClient!: () => {
      fetchItemBody: (url: string) => Promise<string>;
      fetchComments: (url: string) => Promise<unknown>;
    };
    jest.isolateModules(() => {
      ({
        enqueueConsoleItemDetailPrefetch,
      } = require('./consoleItemDetailPrefetch'));
      ({ createConsoleApiClient } = require('./consoleApi'));
    });
    enqueueConsoleItemDetailPrefetch(listPayload(12));
    await flushMicrotasks();
    const client = createConsoleApiClient();
    const body = client.fetchItemBody('https://github.com/o/r/issues/12');
    const comments = client.fetchComments('https://github.com/o/r/issues/12');
    await flushMicrotasks();
    const startedCountBeforeForeground = transport.started.length;
    const backgroundStartedBeforeForeground = new Set(
      transport.started.filter((requestUrl) =>
        isBackgroundDetailRequest(
          requestUrl,
          'https://github.com/o/r/issues/12',
        ),
      ),
    );
    for (let count = 0; count < 30; count += 1) {
      transport.releasePath('/api/itembody');
      transport.releasePath('/api/comments');
      transport.releasePath('/api/issuetitle');
      transport.releasePath('/api/img');
    }
    await Promise.all([body, comments]);
    await flushMicrotasks();
    const backgroundStartedAfterForeground = new Set(
      transport.started.filter((requestUrl) =>
        isBackgroundDetailRequest(
          requestUrl,
          'https://github.com/o/r/issues/12',
        ),
      ),
    );
    expect(transport.started.length).toBeGreaterThan(
      startedCountBeforeForeground,
    );
    expect(backgroundStartedAfterForeground.size).toBeGreaterThan(
      backgroundStartedBeforeForeground.size,
    );
    for (let count = 0; count < 30; count += 1) {
      transport.releasePath('/api/itembody');
      transport.releasePath('/api/comments');
      transport.releasePath('/api/issuetitle');
      transport.releasePath('/api/img');
    }
    await flushMicrotasks();
  });
});
