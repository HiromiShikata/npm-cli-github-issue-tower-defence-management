import { ConsoleNetworkError, readJsonWithLocalCopy } from './consoleApi';

class FakeResponse {
  constructor(readonly body: string) {}
  async json(): Promise<unknown> {
    return JSON.parse(this.body);
  }
}

const URL_KEY =
  '/api/comments?url=https%3A%2F%2Fgithub.com%2Fo%2Fr%2Fissues%2F1';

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

describe('readJsonWithLocalCopy stored-first detail', () => {
  const originalResponse = globalThis.Response;

  beforeAll(() => {
    Object.defineProperty(globalThis, 'Response', {
      configurable: true,
      value: FakeResponse,
    });
  });

  afterAll(() => {
    Object.defineProperty(globalThis, 'Response', {
      configurable: true,
      value: originalResponse,
    });
    removeFakeCaches();
  });

  afterEach(() => {
    removeFakeCaches();
  });

  it('serves the stored detail before a pending network read and then stores newer network content', async () => {
    const entries = installFakeCaches();
    entries.set(URL_KEY, JSON.stringify({ comments: ['stored'] }));
    let resolveNetwork: (value: { comments: string[] }) => void = () => {};
    const networkRead = new Promise<{ comments: string[] }>((resolve) => {
      resolveNetwork = resolve;
    });
    const onSource = jest.fn();
    const readWithSourceUpdates = readJsonWithLocalCopy as unknown as (
      url: string,
      readFromNetwork: () => Promise<{ comments: string[] }>,
      serveOnNetworkFailure?: boolean,
      onSource?: undefined,
      onNetworkSource?: (value: { comments: string[] }) => void,
    ) => Promise<{ comments: string[] }>;
    const storedRead = readWithSourceUpdates(
      URL_KEY,
      () => networkRead,
      true,
      undefined,
      onSource,
    );
    const result = await Promise.race([
      storedRead,
      new Promise<never>((_, reject) => {
        setTimeout(
          () => reject(new Error('stored detail was not served')),
          200,
        );
      }),
    ]);

    expect(result).toEqual({ comments: ['stored'] });

    resolveNetwork({ comments: ['server'] });
    await expect(storedRead).resolves.toEqual({ comments: ['stored'] });
    await expect(onSource).toHaveBeenCalledWith({ comments: ['server'] });
    await expect(
      readJsonWithLocalCopy(URL_KEY, () =>
        Promise.reject(new ConsoleNetworkError('Failed to fetch')),
      ),
    ).resolves.toEqual({ comments: ['server'] });
  });

  it('reports the stored copy as served from the local copy until the network answer arrives, then as not', async () => {
    const entries = installFakeCaches();
    entries.set(URL_KEY, JSON.stringify({ comments: ['stored'] }));
    let resolveNetwork: (value: { comments: string[] }) => void = () => {};
    const networkRead = new Promise<{ comments: string[] }>((resolve) => {
      resolveNetwork = resolve;
    });
    const onSource = jest.fn();
    const readWithSourceUpdates = readJsonWithLocalCopy as unknown as (
      url: string,
      readFromNetwork: () => Promise<{ comments: string[] }>,
      serveOnNetworkFailure?: boolean,
      onSource?: (isLocalCopy: boolean) => void,
    ) => Promise<{ comments: string[] }>;
    const storedRead = readWithSourceUpdates(
      URL_KEY,
      () => networkRead,
      true,
      onSource,
    );
    await storedRead;
    expect(onSource.mock.calls).toEqual([[true]]);

    resolveNetwork({ comments: ['server'] });
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(onSource.mock.calls).toEqual([[true], [false]]);
  });
});

describe('readJsonWithLocalCopy current behaviour', () => {
  const currentBehaviourCases = [
    {
      name: 'stores a successful network read',
      stored: undefined,
      network: Promise.resolve({ comments: ['server'] }),
      fallback: true,
      expected: { comments: ['server'] },
      expectedError: undefined,
    },
    {
      name: 'serves a stored copy after a network failure',
      stored: { comments: ['stored'] },
      network: Promise.reject(new ConsoleNetworkError('Failed to fetch')),
      fallback: true,
      expected: { comments: ['stored'] },
      expectedError: undefined,
    },
    {
      name: 'rethrows a network failure without a stored copy',
      stored: undefined,
      network: Promise.reject(new ConsoleNetworkError('Failed to fetch')),
      fallback: true,
      expected: undefined,
      expectedError: ConsoleNetworkError,
    },
    {
      name: 'rethrows a network failure when serving a stored copy is disabled',
      stored: { comments: ['stored'] },
      network: Promise.reject(new ConsoleNetworkError('Failed to fetch')),
      fallback: false,
      expected: undefined,
      expectedError: ConsoleNetworkError,
    },
  ] as const;
  const originalResponse = globalThis.Response;

  beforeAll(() => {
    Object.defineProperty(globalThis, 'Response', {
      configurable: true,
      value: FakeResponse,
    });
  });

  afterAll(() => {
    Object.defineProperty(globalThis, 'Response', {
      configurable: true,
      value: originalResponse,
    });
    removeFakeCaches();
  });

  it('keeps each pinned local-copy contract', async () => {
    for (const currentCase of currentBehaviourCases) {
      const entries = installFakeCaches();
      if (currentCase.stored !== undefined) {
        entries.set(URL_KEY, JSON.stringify(currentCase.stored));
      }

      const result = readJsonWithLocalCopy(
        URL_KEY,
        () => currentCase.network,
        currentCase.fallback,
      );

      if (currentCase.expectedError === undefined) {
        await expect(result).resolves.toEqual(currentCase.expected);
      } else {
        await expect(result).rejects.toBeInstanceOf(currentCase.expectedError);
      }

      if (currentCase.name === 'stores a successful network read') {
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(entries.get(URL_KEY)).toBe(
          JSON.stringify({ comments: ['server'] }),
        );
      }
      removeFakeCaches();
    }
  });
});
