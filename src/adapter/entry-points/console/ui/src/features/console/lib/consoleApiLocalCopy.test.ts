import 'fake-indexeddb/auto';
import {
  ConsoleNetworkError,
  ConsoleRateLimitedError,
  ConsoleServerError,
  ConsoleUpstreamUnavailableError,
  consoleItemDetailCacheKeys,
  createConsoleApiClient,
  createConsoleLocalCopyReaders,
  fetchProjectList,
  hasLocalCopyForKeys,
  isConsoleResourceServedFromLocalCopy,
  isConsoleServerSideFailure,
  readJsonWithLocalCopy,
  readLocalItemMarkdownSources,
} from './consoleApi';
import { writeConsoleDetails } from './consoleDeviceStore';
import { consoleStoredPayloadKey } from './consoleStoredItemDetail';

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

  it('serves a newer synchronized body and comments after the device goes offline', async () => {
    const { entries } = installFakeCaches();
    const itemUrl = 'https://github.com/o/r/issues/99';
    const encoded = encodeURIComponent(itemUrl);
    const oldComment = {
      id: 1,
      author: 'octocat',
      body: 'old comment',
      createdAt: '2026-11-28T00:00:00Z',
    };
    const newComment = { ...oldComment, body: 'new comment' };
    global.fetch = jest.fn(async (input) => {
      const requestUrl = String(input);
      if (requestUrl.includes('/api/itembody')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ body: 'old body' }),
        };
      }
      if (requestUrl.includes('/api/comments')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ comments: [oldComment] }),
        };
      }
      throw new Error(`Unexpected request: ${requestUrl}`);
    }) as unknown as typeof fetch;
    const client = createConsoleApiClient();

    await client.fetchItemBody(itemUrl);
    await client.fetchComments(itemUrl);
    await writeConsoleDetails('newer-device-copy', [
      {
        projectItemId: 'PVTI_newer_device_copy',
        revision: 2,
        detail: {
          sourceUpdatedAt: '2026-11-29T00:00:00Z',
          payloads: {
            [consoleStoredPayloadKey('/api/itembody', itemUrl)]: {
              body: 'new body',
            },
            [consoleStoredPayloadKey('/api/comments', itemUrl)]: {
              comments: [newComment],
            },
          },
        },
      },
    ]);
    expect(entries.get(`/api/itembody?url=${encoded}`)).toContain('old body');
    expect(entries.get(`/api/comments?url=${encoded}`)).toContain(
      'old comment',
    );

    global.fetch = jest.fn(async () => {
      throw new TypeError('Failed to fetch');
    }) as unknown as typeof fetch;

    await expect(client.fetchItemBody(itemUrl)).resolves.toBe('new body');
    await expect(client.fetchComments(itemUrl)).resolves.toEqual([newComment]);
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

  it('classifies a failed item detail read by status without serving the stored copy for statuses other than 502, 503 and 504, and marks 429 as retryable', async () => {
    const { entries } = installFakeCaches();
    entries.set(URL_KEY, JSON.stringify({ comments: [] }));
    const cases: {
      status: number;
      expected: new (...args: never[]) => Error;
    }[] = [
      { status: 500, expected: ConsoleServerError },
      { status: 501, expected: ConsoleServerError },
      { status: 404, expected: Error },
      { status: 429, expected: ConsoleRateLimitedError },
      { status: 400, expected: Error },
      { status: 401, expected: Error },
      { status: 403, expected: Error },
    ];
    for (const { status, expected } of cases) {
      global.fetch = jest.fn(async () => ({
        ok: false,
        status,
        json: async () => {
          throw new SyntaxError('not json');
        },
      })) as unknown as typeof fetch;
      const rejection = await createConsoleApiClient()
        .fetchComments('https://github.com/o/r/issues/1')
        .catch((cause: unknown) => cause);
      expect(rejection).toBeInstanceOf(expected);
      expect(rejection instanceof ConsoleServerError).toBe(status >= 500);
      expect(rejection instanceof ConsoleUpstreamUnavailableError).toBe(false);
      expect(isConsoleServerSideFailure(rejection)).toBe(
        status >= 500 || status === 429,
      );
      expect((rejection as Error).message).toBe(`HTTP ${status}`);
    }
  });

  it('throws a network failure instead of serving a stored copy when the local-copy fallback is off, so a prefetch can pause', async () => {
    const { entries } = installFakeCaches();
    entries.set(
      '/api/comments?url=https%3A%2F%2Fgithub.com%2Fo%2Fr%2Fissues%2F1',
      JSON.stringify({ comments: [] }),
    );
    global.fetch = jest.fn(async () => {
      throw new TypeError('Failed to fetch');
    }) as unknown as typeof fetch;

    await expect(
      createConsoleApiClient({ localCopyFallback: false }).fetchComments(
        'https://github.com/o/r/issues/1',
      ),
    ).rejects.toBeInstanceOf(ConsoleNetworkError);
  });

  it('reports a resource as served from the local copy after a network failure and as confirmed again after a network success', async () => {
    const { entries } = installFakeCaches();
    const resourceUrl = 'https://github.com/o/r/issues/1';
    entries.set(URL_KEY, JSON.stringify({ comments: [] }));
    global.fetch = jest.fn(async () => {
      throw new TypeError('Failed to fetch');
    }) as unknown as typeof fetch;
    await createConsoleApiClient().fetchComments(resourceUrl);
    expect(
      isConsoleResourceServedFromLocalCopy('/api/comments', resourceUrl),
    ).toBe(true);
    expect(
      isConsoleResourceServedFromLocalCopy('/api/itembody', resourceUrl),
    ).toBe(false);

    global.fetch = jest.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ comments: [] }),
    })) as unknown as typeof fetch;
    await createConsoleApiClient().fetchComments(resourceUrl);
    expect(
      isConsoleResourceServedFromLocalCopy('/api/comments', resourceUrl),
    ).toBe(false);
  });

  it('lists the detail cache keys of an issue and of a pull request', () => {
    const url = 'https://github.com/o/r/pull/1';
    const encoded = encodeURIComponent(url);
    expect({
      issue: consoleItemDetailCacheKeys(url, {
        isPr: false,
        loadsRelatedPullRequests: false,
      }),
      pullRequest: consoleItemDetailCacheKeys(url, {
        isPr: true,
        loadsRelatedPullRequests: false,
      }),
    }).toEqual({
      issue: [
        `/api/itembody?url=${encoded}`,
        `/api/comments?url=${encoded}`,
        `/api/issuetitle?url=${encoded}`,
      ],
      pullRequest: [
        `/api/itembody?url=${encoded}`,
        `/api/comments?url=${encoded}`,
        `/api/issuetitle?url=${encoded}`,
        `/api/prfiles?url=${encoded}`,
        `/api/prcommits?url=${encoded}`,
        `/api/pullrequeststatus?url=${encoded}`,
      ],
    });
  });

  it('reports a copy as present only when every key of the item is stored', async () => {
    const { entries } = installFakeCaches();
    const keys = ['/api/itembody?url=a', '/api/comments?url=a'];
    entries.set(keys[0], '{}');

    const partial = await hasLocalCopyForKeys(keys);
    entries.set(keys[1], '{}');
    const complete = await hasLocalCopyForKeys(keys);

    expect({ partial, complete }).toEqual({ partial: false, complete: true });
  });

  it('reads the stored item body followed by stored comment bodies', async () => {
    const { entries } = installFakeCaches();
    const itemUrl = 'https://github.com/o/r/issues/1';
    const encoded = encodeURIComponent(itemUrl);
    entries.set(
      `/api/itembody?url=${encoded}`,
      JSON.stringify({ body: 'body' }),
    );
    entries.set(
      `/api/comments?url=${encoded}`,
      JSON.stringify({ comments: [{ body: 'first' }, { body: 'second' }] }),
    );

    await expect(readLocalItemMarkdownSources(itemUrl)).resolves.toEqual([
      'body',
      'first',
      'second',
    ]);
  });

  it.each([
    ['the body copy is missing', 'body'],
    ['the comments copy is missing', 'comments'],
    ['the body copy is unreadable', 'unreadable'],
    ['Cache Storage is unavailable', 'unavailable'],
  ])('returns null when %s', async (_name, missingPart) => {
    const itemUrl = 'https://github.com/o/r/issues/1';
    const encoded = encodeURIComponent(itemUrl);
    if (missingPart === 'unavailable') {
      removeFakeCaches();
    } else {
      const { entries } = installFakeCaches();
      if (missingPart !== 'body') {
        entries.set(
          `/api/itembody?url=${encoded}`,
          JSON.stringify({ body: 'body' }),
        );
      }
      if (missingPart !== 'comments') {
        entries.set(
          `/api/comments?url=${encoded}`,
          missingPart === 'unreadable'
            ? '{not-json'
            : JSON.stringify({ comments: [] }),
        );
      }
    }

    await expect(readLocalItemMarkdownSources(itemUrl)).resolves.toBeNull();
  });
});

describe('createConsoleLocalCopyReaders', () => {
  const originalResponse = globalThis.Response;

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
  });

  afterEach(() => {
    removeFakeCaches();
  });

  it('parses the stored item body and comments the same way the network read does', async () => {
    const { entries } = installFakeCaches();
    const itemUrl = 'https://github.com/o/r/issues/1';
    const encoded = encodeURIComponent(itemUrl);
    entries.set(
      `/api/itembody?url=${encoded}`,
      JSON.stringify({ body: 'stored body' }),
    );
    entries.set(
      `/api/comments?url=${encoded}`,
      JSON.stringify({
        comments: [
          { id: 3, author: 'octocat', body: 'hi', createdAt: '2026-11-28' },
        ],
      }),
    );
    const readers = createConsoleLocalCopyReaders();

    await expect(readers.readItemBody(itemUrl)).resolves.toBe('stored body');
    await expect(readers.readComments(itemUrl)).resolves.toEqual([
      { id: 3, author: 'octocat', body: 'hi', createdAt: '2026-11-28' },
    ]);
  });

  it('reports no copy for an item that was never stored and when Cache Storage is unavailable', async () => {
    const itemUrl = 'https://github.com/o/r/issues/2';
    installFakeCaches();
    const readers = createConsoleLocalCopyReaders();
    const missing = await readers.readComments(itemUrl);
    removeFakeCaches();
    const unavailable = await readers.readItemBody(itemUrl);

    expect({ missing, unavailable }).toEqual({
      missing: undefined,
      unavailable: undefined,
    });
  });
});
