import { act, renderHook } from '@testing-library/react';
import { useConsoleCaches } from './useConsoleCaches';
import { useConsoleResource } from './useConsoleResource';

class FakeResponse {
  readonly body: string;
  constructor(body: string) {
    this.body = body;
  }
  async json(): Promise<unknown> {
    return JSON.parse(this.body);
  }
}

const ITEM_URL = 'https://github.com/o/r/issues/1';
const COMMENTS_KEY = `/api/comments?url=${encodeURIComponent(ITEM_URL)}`;
const BODY_KEY = `/api/itembody?url=${encodeURIComponent(ITEM_URL)}`;

const installFakeCaches = (): Map<string, string> => {
  const entries = new Map<string, string>();
  const cache = {
    match: async (url: string) =>
      entries.has(url) ? new FakeResponse(entries.get(url) ?? '') : undefined,
    put: async (url: string, response: FakeResponse) => {
      entries.set(url, response.body);
    },
  };
  Object.defineProperty(globalThis, 'caches', {
    value: { open: async () => cache },
    configurable: true,
    writable: true,
  });
  return entries;
};

const stalledFetch = (): jest.Mock =>
  jest.fn(
    (_url: string, init?: { signal?: AbortSignal }) =>
      new Promise<never>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
        });
      }),
  );

const flush = async (milliseconds: number): Promise<void> => {
  await act(async () => {
    await jest.advanceTimersByTimeAsync(milliseconds);
  });
};

const STORED_COMMENT = {
  id: 7,
  author: 'octocat',
  body: 'stored comment',
  createdAt: '2026-11-28T00:00:00Z',
};

describe('useConsoleResource with a stalled network', () => {
  const originalResponse = globalThis.Response;
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    jest.useFakeTimers();
    Object.defineProperty(globalThis, 'Response', {
      value: FakeResponse,
      configurable: true,
      writable: true,
    });
  });

  afterEach(() => {
    jest.useRealTimers();
    Object.defineProperty(globalThis, 'Response', {
      value: originalResponse,
      configurable: true,
      writable: true,
    });
    globalThis.fetch = originalFetch;
    Reflect.deleteProperty(globalThis as Record<string, unknown>, 'caches');
  });

  it('shows the stored comments at once while the network request is still pending', async () => {
    const entries = installFakeCaches();
    entries.set(COMMENTS_KEY, JSON.stringify({ comments: [STORED_COMMENT] }));
    globalThis.fetch = stalledFetch() as unknown as typeof fetch;

    const { result } = renderHook(() => {
      const caches = useConsoleCaches();
      return useConsoleResource(caches.comments, ITEM_URL, ITEM_URL, []);
    });
    await flush(100);

    expect({
      isLoading: result.current.isLoading,
      bodies: result.current.data.map((comment) => comment.body),
    }).toEqual({ isLoading: false, bodies: ['stored comment'] });
  });

  it('flags the stored comments as unconfirmed while the network request is still pending', async () => {
    const entries = installFakeCaches();
    entries.set(COMMENTS_KEY, JSON.stringify({ comments: [STORED_COMMENT] }));
    globalThis.fetch = stalledFetch() as unknown as typeof fetch;

    const { result } = renderHook(() => {
      const caches = useConsoleCaches();
      return useConsoleResource(caches.comments, ITEM_URL, ITEM_URL, []);
    });
    await flush(100);

    expect({
      bodies: result.current.data.map((comment) => comment.body),
      isUnconfirmedCopy: result.current.isUnconfirmedCopy,
      error: result.current.error,
    }).toEqual({
      bodies: ['stored comment'],
      isUnconfirmedCopy: true,
      error: null,
    });
  });

  it('replaces the stored comments with the network comments and clears the unconfirmed flag once the network answers', async () => {
    const entries = installFakeCaches();
    entries.set(COMMENTS_KEY, JSON.stringify({ comments: [STORED_COMMENT] }));
    let answerNetwork: (value: unknown) => void = () => undefined;
    globalThis.fetch = jest.fn(
      () =>
        new Promise((resolve) => {
          answerNetwork = (value) =>
            resolve({
              ok: true,
              status: 200,
              json: async () => value,
            });
        }),
    ) as unknown as typeof fetch;

    const { result } = renderHook(() => {
      const caches = useConsoleCaches();
      return useConsoleResource(caches.comments, ITEM_URL, ITEM_URL, []);
    });
    await flush(100);
    expect(result.current.isUnconfirmedCopy).toBe(true);

    await act(async () => {
      answerNetwork({
        comments: [{ ...STORED_COMMENT, id: 8, body: 'newer comment' }],
      });
    });
    await flush(100);

    expect({
      bodies: result.current.data.map((comment) => comment.body),
      isUnconfirmedCopy: result.current.isUnconfirmedCopy,
    }).toEqual({ bodies: ['newer comment'], isUnconfirmedCopy: false });
  });

  it('flags the stored comments as unconfirmed once the refresh has failed', async () => {
    const entries = installFakeCaches();
    entries.set(COMMENTS_KEY, JSON.stringify({ comments: [STORED_COMMENT] }));
    globalThis.fetch = stalledFetch() as unknown as typeof fetch;

    const { result } = renderHook(() => {
      const caches = useConsoleCaches();
      return useConsoleResource(caches.comments, ITEM_URL, ITEM_URL, []);
    });
    await flush(60000);

    expect({
      bodies: result.current.data.map((comment) => comment.body),
      isUnconfirmedCopy: result.current.isUnconfirmedCopy,
    }).toEqual({ bodies: ['stored comment'], isUnconfirmedCopy: true });
  });

  it('shows the stored description at once while the network request is still pending', async () => {
    const entries = installFakeCaches();
    entries.set(BODY_KEY, JSON.stringify({ body: 'stored description' }));
    globalThis.fetch = stalledFetch() as unknown as typeof fetch;

    const { result } = renderHook(() => {
      const caches = useConsoleCaches();
      return useConsoleResource(caches.body, ITEM_URL, ITEM_URL, '');
    });
    await flush(100);

    expect({
      isLoading: result.current.isLoading,
      data: result.current.data,
    }).toEqual({ isLoading: false, data: 'stored description' });
  });

  it('keeps showing Loading only when no stored copy exists and the request is still inside its timeout', async () => {
    installFakeCaches();
    globalThis.fetch = stalledFetch() as unknown as typeof fetch;

    const { result } = renderHook(() => {
      const caches = useConsoleCaches();
      return useConsoleResource(caches.body, ITEM_URL, ITEM_URL, '');
    });
    await flush(1000);

    expect(result.current.isLoading).toBe(true);
  });

  it('stops showing Loading for a stalled request with no stored copy and keeps retrying it', async () => {
    installFakeCaches();
    const fetchMock = stalledFetch();
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const { result } = renderHook(() => {
      const caches = useConsoleCaches();
      return useConsoleResource(caches.body, ITEM_URL, ITEM_URL, '');
    });
    await flush(120000);

    expect({
      isLoading: result.current.isLoading,
      hasError: result.current.error !== null,
      retried: fetchMock.mock.calls.length > 1,
    }).toEqual({ isLoading: false, hasError: true, retried: true });
  });

  it('replaces the stored copy with newer data once the network answers', async () => {
    const entries = installFakeCaches();
    entries.set(BODY_KEY, JSON.stringify({ body: 'stored description' }));
    let answer: ((value: unknown) => void) | undefined;
    globalThis.fetch = jest.fn(
      () =>
        new Promise((resolve) => {
          answer = resolve;
        }),
    ) as unknown as typeof fetch;

    const { result } = renderHook(() => {
      const caches = useConsoleCaches();
      return useConsoleResource(caches.body, ITEM_URL, ITEM_URL, '');
    });
    await flush(100);
    expect(result.current.data).toBe('stored description');

    await act(async () => {
      answer?.({
        ok: true,
        status: 200,
        json: async () => ({ body: 'newer description' }),
      });
      await jest.advanceTimersByTimeAsync(0);
    });

    expect(result.current.data).toBe('newer description');
  });

  it('keeps showing the stored copy without an error while the network keeps failing', async () => {
    const entries = installFakeCaches();
    entries.set(BODY_KEY, JSON.stringify({ body: 'stored description' }));
    globalThis.fetch = jest.fn(async () => {
      throw new TypeError('Failed to fetch');
    }) as unknown as typeof fetch;

    const { result } = renderHook(() => {
      const caches = useConsoleCaches();
      return useConsoleResource(caches.body, ITEM_URL, ITEM_URL, '');
    });
    await flush(60000);

    expect({
      data: result.current.data,
      error: result.current.error,
      isLoading: result.current.isLoading,
    }).toEqual({
      data: 'stored description',
      error: null,
      isLoading: false,
    });
  });

  it('keeps the stored copy and logs a non-network failure of the refresh instead of dropping it silently', async () => {
    const entries = installFakeCaches();
    entries.set(BODY_KEY, JSON.stringify({ body: 'stored description' }));
    globalThis.fetch = jest.fn(async () => ({
      ok: false,
      status: 500,
      json: async () => ({ error: 'server exploded' }),
    })) as unknown as typeof fetch;
    const warn = jest
      .spyOn(console, 'warn')
      .mockImplementation(() => undefined);

    const { result } = renderHook(() => {
      const caches = useConsoleCaches();
      return useConsoleResource(caches.body, ITEM_URL, ITEM_URL, '');
    });
    await flush(100);

    expect(result.current.data).toBe('stored description');
    expect(warn).toHaveBeenCalledWith(
      'Failed to refresh a resource; the stored copy stays shown:',
      expect.objectContaining({ message: 'server exploded' }),
    );
    warn.mockRestore();
  });
});
