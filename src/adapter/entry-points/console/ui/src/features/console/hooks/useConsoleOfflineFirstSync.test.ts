import { act, renderHook, waitFor } from '@testing-library/react';
import { useConsoleOfflineFirstSync } from './useConsoleOfflineFirstSync';

describe('useConsoleOfflineFirstSync', () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('renders stored lists before the pending network request resolves', async () => {
    const fetchList = jest.fn(() => new Promise<unknown>(() => undefined));
    const { result } = renderHook(() =>
      useConsoleOfflineFirstSync({
        pjcode: 'acme',
        loadCachedLists: jest.fn(async () => ({
          todo: [{ itemId: 'cached' }],
        })),
        loadCachedDetails: jest.fn(async () => ({})),
        fetchList,
      }),
    );

    await act(async () => undefined);
    expect(result.current.lists).toEqual({ todo: [{ itemId: 'cached' }] });
    expect(result.current.isLoading).toBe(false);
    expect(fetchList).not.toHaveBeenCalled();
  });

  it('keeps stored lists and leaves loading after the network fails', async () => {
    const fetchList = jest.fn(async () => {
      throw new Error('offline');
    });
    const { result } = renderHook(() =>
      useConsoleOfflineFirstSync({
        pjcode: 'acme',
        loadCachedLists: jest.fn(async () => ({
          todo: [{ itemId: 'cached' }],
        })),
        loadCachedDetails: jest.fn(async () => ({})),
        fetchList,
      }),
    );

    await act(async () => undefined);
    jest.advanceTimersByTime(50);
    await waitFor(() => expect(result.current.isOffline).toBe(true));
    expect(result.current.lists).toEqual({ todo: [{ itemId: 'cached' }] });
    expect(result.current.isLoading).toBe(false);
  });
});
