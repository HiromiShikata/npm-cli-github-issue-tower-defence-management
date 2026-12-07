import { act, renderHook } from '@testing-library/react';
import { ConsoleRateLimitedError } from '../lib/consoleApi';
import { ResourceCache } from '../lib/resourceCache';
import { useConsoleResource } from './useConsoleResource';

type Behaviour = 'confirmed' | 'rate limited' | 'client error';

const buildCache = (
  options: { localCopy?: string; localCopyDelayMs?: number } = {},
): {
  cache: ResourceCache<string>;
  fetcher: jest.Mock<Promise<string>, [string]>;
  behave: (behaviour: Behaviour) => void;
} => {
  let behaviour: Behaviour = 'confirmed';
  const fetcher = jest.fn<Promise<string>, [string]>(async () => {
    if (behaviour === 'rate limited') {
      throw new ConsoleRateLimitedError('HTTP 429', 429);
    }
    if (behaviour === 'client error') {
      throw new Error('HTTP 404');
    }
    return 'server copy';
  });
  const cache = new ResourceCache<string>(
    fetcher,
    options.localCopy === undefined
      ? undefined
      : () =>
          options.localCopyDelayMs === undefined
            ? Promise.resolve(options.localCopy)
            : new Promise<string>((resolve) => {
                setTimeout(
                  () => resolve(options.localCopy ?? ''),
                  options.localCopyDelayMs,
                );
              }),
  );
  return {
    cache,
    fetcher,
    behave: (next) => {
      behaviour = next;
    },
  };
};

const flushAsync = async (milliseconds: number): Promise<void> => {
  await act(async () => {
    await jest.advanceTimersByTimeAsync(milliseconds);
  });
};

describe('useConsoleResource when the server answers with HTTP 429 rate limiting', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

  it('keeps requesting while an in-memory copy is shown and removes the notice once the server answers', async () => {
    const server = buildCache();
    await server.cache.refresh('k', 'u');
    server.behave('rate limited');
    const { result } = renderHook(() =>
      useConsoleResource(server.cache, 'k', 'u', 'fallback'),
    );
    await flushAsync(0);
    expect(result.current.isUnconfirmedCopy).toBe(true);
    const callsAfterFirstFailure = server.fetcher.mock.calls.length;

    await flushAsync(1000);
    expect(server.fetcher.mock.calls.length).toBe(callsAfterFirstFailure + 1);
    expect(result.current.isUnconfirmedCopy).toBe(true);

    server.behave('confirmed');
    await flushAsync(2000);
    expect(result.current.data).toBe('server copy');
    expect(result.current.isUnconfirmedCopy).toBe(false);
  });

  it('keeps requesting while a local copy is shown and removes the notice once the server answers', async () => {
    const server = buildCache({ localCopy: 'local copy' });
    server.behave('rate limited');
    const { result } = renderHook(() =>
      useConsoleResource(server.cache, 'k', 'u', 'fallback'),
    );
    await flushAsync(0);
    expect(result.current.data).toBe('local copy');
    expect(result.current.isUnconfirmedCopy).toBe(true);
    expect(server.fetcher).toHaveBeenCalledTimes(1);

    await flushAsync(1000);
    expect(server.fetcher).toHaveBeenCalledTimes(2);

    server.behave('confirmed');
    await flushAsync(2000);
    expect(result.current.data).toBe('server copy');
    expect(result.current.isUnconfirmedCopy).toBe(false);
  });

  it('requests again when the window comes online while a copy is shown', async () => {
    const server = buildCache({ localCopy: 'local copy' });
    server.behave('rate limited');
    const { result } = renderHook(() =>
      useConsoleResource(server.cache, 'k', 'u', 'fallback'),
    );
    await flushAsync(0);
    server.behave('confirmed');
    await act(async () => {
      window.dispatchEvent(new Event('online'));
      await jest.advanceTimersByTimeAsync(0);
    });
    expect(result.current.isUnconfirmedCopy).toBe(false);
    expect(result.current.data).toBe('server copy');
  });

  it('does not request again after a client error while a copy is shown', async () => {
    const server = buildCache({ localCopy: 'local copy' });
    server.behave('client error');
    const { result } = renderHook(() =>
      useConsoleResource(server.cache, 'k', 'u', 'fallback'),
    );
    await flushAsync(0);
    expect(result.current.isUnconfirmedCopy).toBe(true);
    await flushAsync(120000);
    expect(server.fetcher).toHaveBeenCalledTimes(1);
  });

  it('does not request again and shows the error when no copy is shown', async () => {
    const server = buildCache();
    server.behave('rate limited');
    const { result } = renderHook(() =>
      useConsoleResource(server.cache, 'k', 'u', 'fallback'),
    );
    await flushAsync(0);
    expect(result.current.error).toBe('HTTP 429');
    await flushAsync(120000);
    expect(server.fetcher).toHaveBeenCalledTimes(1);
  });

  it('requests again when the local copy appears after the rate-limit error has already arrived', async () => {
    const server = buildCache({
      localCopy: 'local copy',
      localCopyDelayMs: 50,
    });
    server.behave('rate limited');
    const { result } = renderHook(() =>
      useConsoleResource(server.cache, 'k', 'u', 'fallback'),
    );
    await flushAsync(0);
    expect(result.current.error).toBe('HTTP 429');

    await flushAsync(50);
    expect(result.current.data).toBe('local copy');
    expect(result.current.isUnconfirmedCopy).toBe(true);

    server.behave('confirmed');
    await flushAsync(1000);
    expect(result.current.data).toBe('server copy');
    expect(result.current.isUnconfirmedCopy).toBe(false);
  });

  it('requests again when the tab becomes visible while a copy is shown', async () => {
    const server = buildCache({ localCopy: 'local copy' });
    server.behave('rate limited');
    const { result } = renderHook(() =>
      useConsoleResource(server.cache, 'k', 'u', 'fallback'),
    );
    await flushAsync(0);
    expect(result.current.isUnconfirmedCopy).toBe(true);

    server.behave('confirmed');
    Object.defineProperty(document, 'visibilityState', {
      value: 'visible',
      configurable: true,
    });
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
      await jest.advanceTimersByTimeAsync(0);
    });
    Reflect.deleteProperty(document, 'visibilityState');
    expect(result.current.data).toBe('server copy');
    expect(result.current.isUnconfirmedCopy).toBe(false);
  });
});
