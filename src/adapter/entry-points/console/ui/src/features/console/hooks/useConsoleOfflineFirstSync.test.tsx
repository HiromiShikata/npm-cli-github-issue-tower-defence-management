import { renderHook, waitFor } from '@testing-library/react';
import { useConsoleOfflineFirstSync } from './useConsoleOfflineFirstSync';

describe('useConsoleOfflineFirstSync', () => {
  it('renders cached lists and details without waiting for network', async () => {
    const fetchList = jest.fn(() => new Promise(() => undefined));
    const { result } = renderHook(() =>
      useConsoleOfflineFirstSync({
        pjcode: 'acme',
        loadCachedLists: jest.fn(async () => ({
          todo: [{ itemId: 'item-1' }],
        })),
        loadCachedDetails: jest.fn(async () => ({
          'item-1': { title: 'Cached' },
        })),
        fetchList,
      }),
    );

    await waitFor(() => expect(result.current.lists.todo).toHaveLength(1));

    expect(result.current.details['item-1']).toEqual({ title: 'Cached' });
    expect(result.current.isLoading).toBe(false);
    expect(fetchList).not.toHaveBeenCalled();
  });

  it('keeps cached content visible with stale offline status after a network failure', async () => {
    const { result } = renderHook(() =>
      useConsoleOfflineFirstSync({
        pjcode: 'acme',
        loadCachedLists: jest.fn(async () => ({
          todo: [{ itemId: 'item-1' }],
        })),
        loadCachedDetails: jest.fn(async () => ({})),
        fetchList: jest.fn(async () => {
          throw new Error('offline');
        }),
      }),
    );

    await waitFor(() => expect(result.current.isOffline).toBe(true));

    expect(result.current.lists.todo).toHaveLength(1);
    expect(result.current.isStale).toBe(true);
    expect(result.current.isLoading).toBe(false);
    expect(result.current.message).not.toBe('Not loaded.');
  });

  it('exposes a retryable error state when the database open is blocked', async () => {
    const { result } = renderHook(() =>
      useConsoleOfflineFirstSync({
        pjcode: 'acme',
        loadCachedLists: jest.fn(async () => {
          throw Object.assign(new Error('blocked'), {
            name: 'ConsoleSyncDatabaseBlockedError',
            retryable: true,
          });
        }),
        loadCachedDetails: jest.fn(async () => ({})),
        fetchList: jest.fn(),
      }),
    );

    await waitFor(() => expect(result.current.error?.retryable).toBe(true));
    expect(result.current.isRetryable).toBe(true);
  });
});
