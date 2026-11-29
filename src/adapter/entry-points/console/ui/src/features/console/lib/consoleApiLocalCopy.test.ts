import {
  ConsoleNetworkError,
  createConsoleApiClient,
  fetchProjectList,
  readJsonWithLocalCopy,
} from './consoleApi';

class FakeResponse {
  readonly body: string;
  constructor(body: string) {
    this.body = body;
  }
  async json(): Promise<unknown> {
    return JSON.parse(this.body);
  }
}

const URL_KEY =
  '/api/comments?url=https%3A%2F%2Fgithub.com%2Fo%2Fr%2Fissues%2F1';

const installFakeCaches = (options: { putFails?: boolean } = {}) => {
  const entries = new Map<string, string>();
  const cache = {
    match: async (url: string) =>
      entries.has(url) ? new FakeResponse(entries.get(url) ?? '') : undefined,
    put: async (url: string, response: FakeResponse) => {
      if (options.putFails === true) throw new Error('storage quota exceeded');
      entries.set(url, response.body);
    },
  };
  Object.defineProperty(globalThis, 'caches', {
    value: { open: async () => cache },
    configurable: true,
    writable: true,
  });
  return { entries };
};

const removeFakeCaches = (): void => {
  Reflect.deleteProperty(globalThis as Record<string, unknown>, 'caches');
};

describe('readJsonWithLocalCopy', () => {
  const originalResponse = globalThis.Response;
  const originalFetch = globalThis.fetch;

  beforeAll(() => {
    Object.defineProperty(globalThis, 'Response', {
      value: FakeResponse,
      configurable: true,
      writable: true,
    });
  });

  afterAll(() => {
    Object.defineProperty(globalThis, 'Response', {
      value: originalResponse,
      configurable: true,
      writable: true,
    });
    removeFakeCaches();
  });

  afterEach(() => {
    removeFakeCaches();
    globalThis.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  it('returns the network value and keeps it as the local copy for a later network failure', async () => {
    installFakeCaches();
    await expect(
      readJsonWithLocalCopy(URL_KEY, async () => ({ comments: ['first'] })),
    ).resolves.toEqual({ comments: ['first'] });
    await new Promise((resolve) => setTimeout(resolve, 0));

    await expect(
      readJsonWithLocalCopy(URL_KEY, async () => {
        throw new ConsoleNetworkError('Failed to fetch');
      }),
    ).resolves.toEqual({ comments: ['first'] });
  });

  it('rethrows the network error when a network failure has no local copy', async () => {
    installFakeCaches();
    const cause = new ConsoleNetworkError('Failed to fetch');

    await expect(
      readJsonWithLocalCopy(URL_KEY, () => Promise.reject(cause)),
    ).rejects.toBe(cause);
  });

  it('does not serve the local copy for an HTTP error, which is not a network failure', async () => {
    const { entries } = installFakeCaches();
    entries.set(URL_KEY, JSON.stringify({ comments: ['stored'] }));
    const httpError = new Error('HTTP 500');

    await expect(
      readJsonWithLocalCopy(URL_KEY, () => Promise.reject(httpError)),
    ).rejects.toBe(httpError);
  });

  it('keeps the stored copy when a refresh fails, so a failed refresh never replaces it', async () => {
    const { entries } = installFakeCaches();
    entries.set(URL_KEY, JSON.stringify({ comments: ['stored'] }));

    await expect(
      readJsonWithLocalCopy(URL_KEY, () =>
        Promise.reject(new Error('parse failure')),
      ),
    ).rejects.toThrow('parse failure');
    expect(entries.get(URL_KEY)).toBe(JSON.stringify({ comments: ['stored'] }));
  });

  it('returns the network value and reports the failure when the local copy cannot be written', async () => {
    installFakeCaches({ putFails: true });
    const warn = jest
      .spyOn(console, 'warn')
      .mockImplementation(() => undefined);

    await expect(
      readJsonWithLocalCopy(URL_KEY, async () => ({ comments: ['fresh'] })),
    ).resolves.toEqual({ comments: ['fresh'] });
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(warn).toHaveBeenCalledWith(
      'Failed to store the local copy of a console response:',
      expect.any(Error),
    );
  });

  it('serves the stored copy for an item-detail read when the console server reports the upstream unavailable with HTTP 502', async () => {
    const { entries } = installFakeCaches();
    const url = 'https://github.com/o/r/issues/1';
    entries.set(
      '/api/comments?url=https%3A%2F%2Fgithub.com%2Fo%2Fr%2Fissues%2F1',
      JSON.stringify({
        comments: [
          {
            id: 7,
            author: 'octocat',
            body: 'kept',
            createdAt: '2026-11-28T00:00:00Z',
          },
        ],
      }),
    );
    global.fetch = jest.fn(async () => ({
      ok: false,
      status: 502,
      json: async () => ({ error: 'GitHub unreachable' }),
    })) as unknown as typeof fetch;

    const comments = await createConsoleApiClient().fetchComments(url);

    expect(comments).toEqual([
      {
        id: 7,
        author: 'octocat',
        body: 'kept',
        createdAt: '2026-11-28T00:00:00Z',
      },
    ]);
  });

  it('serves the stored project list when the console server reports the upstream unavailable with HTTP 503', async () => {
    const { entries } = installFakeCaches();
    entries.set(
      '/api/projects',
      JSON.stringify({
        pjcodes: ['stored'],
        projectUrls: null,
        fleetTaskCreateUrl: null,
      }),
    );
    global.fetch = jest.fn(async () => ({
      ok: false,
      status: 503,
      json: async () => ({}),
    })) as unknown as typeof fetch;

    const projects = await fetchProjectList();

    expect(projects.pjcodes).toEqual(['stored']);
  });
});
