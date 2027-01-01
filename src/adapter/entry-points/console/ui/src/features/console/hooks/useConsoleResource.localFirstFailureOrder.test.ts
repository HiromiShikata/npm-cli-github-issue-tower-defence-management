import { act, renderHook } from '@testing-library/react';
import { useConsoleCaches } from './useConsoleCaches';
import { useConsoleResource } from './useConsoleResource';

const ITEM_URL = 'https://github.com/example/repository/issues/1';
const BODY_KEY = `/api/itembody?url=${encodeURIComponent(ITEM_URL)}`;

class StoredResponse {
  readonly headers = new Headers();

  constructor(private readonly body: string) {}

  async json(): Promise<unknown> {
    return JSON.parse(this.body);
  }
}

describe('useConsoleResource local copy failure order', () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    Reflect.deleteProperty(globalThis as Record<string, unknown>, 'caches');
    jest.restoreAllMocks();
  });

  it('shows a stored copy and warns when a server failure precedes the stored read', async () => {
    let releaseCacheMatch: (() => void) | undefined;
    const cacheMatch = new Promise<void>((resolve) => {
      releaseCacheMatch = resolve;
    });
    const cache = {
      match: async (url: string) => {
        await cacheMatch;
        return url === BODY_KEY
          ? new StoredResponse(JSON.stringify({ body: 'stored body' }))
          : undefined;
      },
      put: async (): Promise<void> => undefined,
    };
    Object.defineProperty(globalThis, 'caches', {
      value: { open: async () => cache },
      configurable: true,
      writable: true,
    });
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
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    releaseCacheMatch?.();
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(result.current.data).toBe('stored body');
    expect(warn).toHaveBeenCalledWith(
      'Failed to refresh a resource; the stored copy stays shown:',
      expect.objectContaining({ message: 'server exploded' }),
    );
  });
});
