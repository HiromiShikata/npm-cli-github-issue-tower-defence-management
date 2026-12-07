import { act, renderHook, waitFor } from '@testing-library/react';
import { ResourceCache } from '../lib/resourceCache';
import { useConsoleResource } from './useConsoleResource';

const createDeferred = <T>() => {
  let resolve: (value: T) => void = () => undefined;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
};

const createCacheWithHeldReads = () => {
  const localRead = createDeferred<string | undefined>();
  const networkRead = createDeferred<string>();
  const cache = new ResourceCache<string>(
    () => networkRead.promise,
    () => localRead.promise,
  );
  return { cache, localRead, networkRead };
};

describe('useConsoleResource stored copy read state', () => {
  it('reports the stored copy as being read from the first render until the read settles with a copy', async () => {
    const { cache, localRead } = createCacheWithHeldReads();
    const { result } = renderHook(() =>
      useConsoleResource(cache, 'k', 'u', 'fallback'),
    );

    expect(result.current.isLoading).toBe(true);
    expect(result.current.isReadingStoredCopy).toBe(true);
    expect(result.current.data).toBe('fallback');

    await act(async () => {
      localRead.resolve('stored copy');
    });
    await waitFor(() => expect(result.current.data).toBe('stored copy'));
    expect(result.current.isLoading).toBe(false);
    expect(result.current.isReadingStoredCopy).toBe(false);
  });

  it('stops reporting the stored copy read when it settles without a copy while loading continues until the network settles', async () => {
    const { cache, localRead, networkRead } = createCacheWithHeldReads();
    const { result } = renderHook(() =>
      useConsoleResource(cache, 'k', 'u', 'fallback'),
    );
    expect(result.current.isReadingStoredCopy).toBe(true);

    await act(async () => {
      localRead.resolve(undefined);
    });
    await waitFor(() => expect(result.current.isReadingStoredCopy).toBe(false));
    expect(result.current.isLoading).toBe(true);
    expect(result.current.data).toBe('fallback');

    await act(async () => {
      networkRead.resolve('from network');
    });
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.data).toBe('from network');
    expect(result.current.isReadingStoredCopy).toBe(false);
  });

  it('stops reporting the stored copy read when the network settles first while the stored read is still pending', async () => {
    const { cache, networkRead } = createCacheWithHeldReads();
    const { result } = renderHook(() =>
      useConsoleResource(cache, 'k', 'u', 'fallback'),
    );
    expect(result.current.isReadingStoredCopy).toBe(true);

    await act(async () => {
      networkRead.resolve('from network');
    });
    await waitFor(() => expect(result.current.data).toBe('from network'));
    expect(result.current.isLoading).toBe(false);
    expect(result.current.isReadingStoredCopy).toBe(false);
  });

  it('stops reporting the stored copy read when the network fails first while the stored read is still pending', async () => {
    const localRead = createDeferred<string | undefined>();
    const cache = new ResourceCache<string>(
      async () => {
        throw new Error('server rejected the request');
      },
      () => localRead.promise,
    );
    const { result } = renderHook(() =>
      useConsoleResource(cache, 'k', 'u', 'fallback'),
    );

    await waitFor(() => expect(result.current.error).not.toBeNull());
    expect(result.current.isReadingStoredCopy).toBe(false);
  });

  it('does not report a stored copy read when an in-memory entry exists', async () => {
    const { cache } = createCacheWithHeldReads();
    cache.seed('k', 'in memory copy');
    const readingByRender: boolean[] = [];
    const { result } = renderHook(() => {
      const state = useConsoleResource(cache, 'k', 'u', 'fallback');
      readingByRender.push(state.isReadingStoredCopy);
      return state;
    });

    expect(result.current.isReadingStoredCopy).toBe(false);
    expect(result.current.data).toBe('in memory copy');
    expect(readingByRender.every((reading) => !reading)).toBe(true);
  });

  it('does not report a stored copy read when no key is given', () => {
    const { cache } = createCacheWithHeldReads();
    const { result } = renderHook(() =>
      useConsoleResource(cache, null, null, 'fallback'),
    );

    expect(result.current.isReadingStoredCopy).toBe(false);
  });
});
