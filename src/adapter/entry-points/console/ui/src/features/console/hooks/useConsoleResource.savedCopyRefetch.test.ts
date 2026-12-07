import { act, renderHook } from '@testing-library/react';
import { ConsoleNetworkError } from '../lib/consoleApi';
import { ResourceCache } from '../lib/resourceCache';
import { useConsoleResource } from './useConsoleResource';

type SavedCopyServer = {
  cache: ResourceCache<string>;
  fetcher: jest.Mock<Promise<string>, [string]>;
  confirmWith: (value: string) => void;
};

const buildCacheShowingSavedCopyUntilConfirmed = (
  savedCopy: string,
): SavedCopyServer => {
  let confirmedValue: string | null = null;
  let isServedFromLocalCopy = false;
  const fetcher = jest.fn<Promise<string>, [string]>(async () => {
    if (confirmedValue === null) {
      isServedFromLocalCopy = true;
      return savedCopy;
    }
    isServedFromLocalCopy = false;
    return confirmedValue;
  });
  const cache = new ResourceCache<string>(
    fetcher,
    undefined,
    () => isServedFromLocalCopy,
  );
  return {
    cache,
    fetcher,
    confirmWith: (value) => {
      confirmedValue = value;
    },
  };
};

const flushAsync = async (milliseconds: number): Promise<void> => {
  await act(async () => {
    await jest.advanceTimersByTimeAsync(milliseconds);
  });
};

const dispatchEventInAct = async (
  target: Window | Document,
  event: Event,
): Promise<void> => {
  await act(async () => {
    target.dispatchEvent(event);
    await jest.advanceTimersByTimeAsync(0);
  });
};

const setDocumentVisibility = (state: DocumentVisibilityState): void => {
  Object.defineProperty(document, 'visibilityState', {
    value: state,
    configurable: true,
  });
};

describe('useConsoleResource while a saved copy is shown', () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
    Reflect.deleteProperty(document, 'visibilityState');
  });

  it('requests the server again after the backoff and replaces the saved copy with the server response', async () => {
    const server = buildCacheShowingSavedCopyUntilConfirmed('saved comments');
    const { result } = renderHook(() =>
      useConsoleResource(server.cache, 'k', 'u', 'fallback'),
    );
    await flushAsync(0);
    expect(result.current.data).toBe('saved comments');
    expect(result.current.isUnconfirmedCopy).toBe(true);
    expect(server.fetcher).toHaveBeenCalledTimes(1);

    server.confirmWith('server comments');
    await flushAsync(999);
    expect(server.fetcher).toHaveBeenCalledTimes(1);
    await flushAsync(1);

    expect(server.fetcher).toHaveBeenCalledTimes(2);
    expect(result.current.data).toBe('server comments');
    expect(result.current.isUnconfirmedCopy).toBe(false);
    expect(result.current.isLoading).toBe(false);
  });

  it('keeps the existing backoff while the saved copy is still shown', async () => {
    const server = buildCacheShowingSavedCopyUntilConfirmed('saved comments');
    renderHook(() => useConsoleResource(server.cache, 'k', 'u', 'fallback'));
    await flushAsync(0);
    const checkpoints = [
      { elapsedMs: 999, expectedCalls: 1 },
      { elapsedMs: 1000, expectedCalls: 2 },
      { elapsedMs: 2999, expectedCalls: 2 },
      { elapsedMs: 3000, expectedCalls: 3 },
      { elapsedMs: 6999, expectedCalls: 3 },
      { elapsedMs: 7000, expectedCalls: 4 },
      { elapsedMs: 14999, expectedCalls: 4 },
      { elapsedMs: 15000, expectedCalls: 5 },
      { elapsedMs: 30999, expectedCalls: 5 },
      { elapsedMs: 31000, expectedCalls: 6 },
      { elapsedMs: 60999, expectedCalls: 6 },
      { elapsedMs: 61000, expectedCalls: 7 },
    ];
    let elapsed = 0;
    for (const checkpoint of checkpoints) {
      await flushAsync(checkpoint.elapsedMs - elapsed);
      elapsed = checkpoint.elapsedMs;
      expect(server.fetcher).toHaveBeenCalledTimes(checkpoint.expectedCalls);
    }
  });

  it('requests the server immediately when the window comes online', async () => {
    const server = buildCacheShowingSavedCopyUntilConfirmed('saved comments');
    const { result } = renderHook(() =>
      useConsoleResource(server.cache, 'k', 'u', 'fallback'),
    );
    await flushAsync(0);
    expect(result.current.isUnconfirmedCopy).toBe(true);

    server.confirmWith('server comments');
    await dispatchEventInAct(window, new Event('online'));

    expect(server.fetcher).toHaveBeenCalledTimes(2);
    expect(result.current.data).toBe('server comments');
    expect(result.current.isUnconfirmedCopy).toBe(false);
  });

  it('requests the server immediately when the tab becomes visible', async () => {
    const server = buildCacheShowingSavedCopyUntilConfirmed('saved comments');
    const { result } = renderHook(() =>
      useConsoleResource(server.cache, 'k', 'u', 'fallback'),
    );
    await flushAsync(0);
    server.confirmWith('server comments');

    setDocumentVisibility('hidden');
    await dispatchEventInAct(document, new Event('visibilitychange'));
    expect(server.fetcher).toHaveBeenCalledTimes(1);

    setDocumentVisibility('visible');
    await dispatchEventInAct(document, new Event('visibilitychange'));
    expect(server.fetcher).toHaveBeenCalledTimes(2);
    expect(result.current.data).toBe('server comments');
    expect(result.current.isUnconfirmedCopy).toBe(false);
  });

  it('stops requesting once the server has confirmed the data', async () => {
    const server = buildCacheShowingSavedCopyUntilConfirmed('saved comments');
    renderHook(() => useConsoleResource(server.cache, 'k', 'u', 'fallback'));
    await flushAsync(0);
    server.confirmWith('server comments');
    await flushAsync(1000);
    expect(server.fetcher).toHaveBeenCalledTimes(2);

    await flushAsync(120000);
    await dispatchEventInAct(window, new Event('online'));
    expect(server.fetcher).toHaveBeenCalledTimes(2);
  });

  it('stops requesting after unmount while the saved copy is shown', async () => {
    const server = buildCacheShowingSavedCopyUntilConfirmed('saved comments');
    const { unmount } = renderHook(() =>
      useConsoleResource(server.cache, 'k', 'u', 'fallback'),
    );
    await flushAsync(0);
    unmount();
    await flushAsync(120000);
    await dispatchEventInAct(window, new Event('online'));
    expect(server.fetcher).toHaveBeenCalledTimes(1);
  });
});

describe('useConsoleResource first load that is confirmed', () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('is not requested again after a confirmed response', async () => {
    const fetcher = jest.fn(async () => 'server comments');
    const cache = new ResourceCache<string>(fetcher);
    const { result } = renderHook(() =>
      useConsoleResource(cache, 'k', 'u', 'fallback'),
    );
    await flushAsync(120000);
    await dispatchEventInAct(window, new Event('online'));
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(result.current.isUnconfirmedCopy).toBe(false);
  });

  it('keeps retrying with the backoff after a network failure', async () => {
    let attempts = 0;
    const fetcher = jest.fn(async () => {
      attempts += 1;
      if (attempts < 3) {
        throw new ConsoleNetworkError('Failed to fetch');
      }
      return 'server comments';
    });
    const cache = new ResourceCache<string>(fetcher);
    const { result } = renderHook(() =>
      useConsoleResource(cache, 'k', 'u', 'fallback'),
    );
    await flushAsync(0);
    expect(fetcher).toHaveBeenCalledTimes(1);
    await flushAsync(1000);
    expect(fetcher).toHaveBeenCalledTimes(2);
    await flushAsync(2000);
    expect(fetcher).toHaveBeenCalledTimes(3);
    expect(result.current.data).toBe('server comments');
    await flushAsync(120000);
    expect(fetcher).toHaveBeenCalledTimes(3);
  });
});
