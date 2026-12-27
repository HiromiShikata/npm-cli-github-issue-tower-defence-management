import {
  ConsoleNetworkError,
  ConsoleServerError,
  ConsoleUpstreamUnavailableError,
  readJsonWithLocalCopy,
} from './consoleApi';

class FakeResponse {
  constructor(readonly body: string) {}
  async json(): Promise<unknown> {
    return JSON.parse(this.body);
  }
}

const URL_KEY =
  '/api/comments?url=https%3A%2F%2Fgithub.com%2Fo%2Fr%2Fissues%2F1';
const EVENT_NAME = 'console-local-copy-served';

const installFakeCaches = () => {
  const entries = new Map<string, string>();
  const cache = {
    match: async (url: string) =>
      entries.has(url) ? new FakeResponse(entries.get(url) ?? '') : undefined,
    put: async (url: string, response: FakeResponse) => {
      entries.set(url, response.body);
    },
  };
  Object.defineProperty(globalThis, 'caches', {
    configurable: true,
    value: { open: async () => cache },
  });
  return entries;
};

const removeFakeCaches = (): void => {
  Reflect.deleteProperty(globalThis as Record<string, unknown>, 'caches');
};

describe('readJsonWithLocalCopy saved-copy event', () => {
  const originalResponse = globalThis.Response;
  let eventListener: jest.Mock;

  beforeAll(() => {
    Object.defineProperty(globalThis, 'Response', {
      configurable: true,
      value: FakeResponse,
    });
  });

  beforeEach(() => {
    eventListener = jest.fn();
    window.addEventListener(EVENT_NAME, eventListener);
  });

  afterEach(() => {
    window.removeEventListener(EVENT_NAME, eventListener);
    removeFakeCaches();
    jest.restoreAllMocks();
  });

  afterAll(() => {
    Object.defineProperty(globalThis, 'Response', {
      configurable: true,
      value: originalResponse,
    });
  });

  it.each([
    {
      name: 'a network failure',
      failure: () => new ConsoleNetworkError('Failed to fetch'),
    },
    {
      name: 'an upstream-unavailable failure',
      failure: () => new ConsoleUpstreamUnavailableError('HTTP 502', 502),
    },
  ])(
    'dispatches the event exactly once when serving a saved copy after $name',
    async ({ failure }) => {
      const entries = installFakeCaches();
      entries.set(URL_KEY, JSON.stringify({ comments: ['stored'] }));

      await expect(
        readJsonWithLocalCopy(URL_KEY, () => Promise.reject(failure())),
      ).resolves.toEqual({
        comments: ['stored'],
      });

      expect(eventListener).toHaveBeenCalledTimes(1);
    },
  );

  it('dispatches the event when announceLocalCopyServed is called', () => {
    const consoleApi = require('./consoleApi') as Record<string, unknown>;
    (consoleApi.announceLocalCopyServed as () => void)();

    expect(eventListener).toHaveBeenCalledTimes(1);
  });

  it('does not dispatch while a stored copy is served before a pending network read', async () => {
    const entries = installFakeCaches();
    entries.set(URL_KEY, JSON.stringify({ comments: ['stored'] }));
    let resolveNetwork: (value: { comments: string[] }) => void = () => {};
    const networkRead = new Promise<{ comments: string[] }>((resolve) => {
      resolveNetwork = resolve;
    });

    await expect(
      readJsonWithLocalCopy(URL_KEY, () => networkRead),
    ).resolves.toEqual({ comments: ['stored'] });
    expect(eventListener).not.toHaveBeenCalled();

    resolveNetwork({ comments: ['fresh'] });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(eventListener).not.toHaveBeenCalled();
  });
});

describe('readJsonWithLocalCopy event pinning', () => {
  const originalResponse = globalThis.Response;
  let eventListener: jest.Mock;

  beforeAll(() => {
    Object.defineProperty(globalThis, 'Response', {
      configurable: true,
      value: FakeResponse,
    });
  });

  beforeEach(() => {
    eventListener = jest.fn();
    window.addEventListener(EVENT_NAME, eventListener);
  });

  afterEach(() => {
    window.removeEventListener(EVENT_NAME, eventListener);
    removeFakeCaches();
  });

  afterAll(() => {
    Object.defineProperty(globalThis, 'Response', {
      configurable: true,
      value: originalResponse,
    });
  });

  it('does not dispatch after a successful network read', async () => {
    installFakeCaches();
    await expect(
      readJsonWithLocalCopy(URL_KEY, async () => ({ comments: ['fresh'] })),
    ).resolves.toEqual({ comments: ['fresh'] });
    expect(eventListener).not.toHaveBeenCalled();
  });

  it('does not serve a saved copy or dispatch for a server error', async () => {
    const entries = installFakeCaches();
    entries.set(URL_KEY, JSON.stringify({ comments: ['stored'] }));
    const error = new ConsoleServerError('HTTP 500', 500);

    await expect(
      readJsonWithLocalCopy(URL_KEY, () => Promise.reject(error)),
    ).rejects.toBe(error);
    expect(eventListener).not.toHaveBeenCalled();
  });

  it('rethrows a network failure without a saved copy and does not dispatch', async () => {
    installFakeCaches();
    const error = new ConsoleNetworkError('Failed to fetch');

    await expect(
      readJsonWithLocalCopy(URL_KEY, () => Promise.reject(error)),
    ).rejects.toBe(error);
    expect(eventListener).not.toHaveBeenCalled();
  });
});
