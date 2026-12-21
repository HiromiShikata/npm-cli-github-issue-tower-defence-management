import { act, renderHook, waitFor } from '@testing-library/react';
import { ResourceCache } from '../lib/resourceCache';
import { useConsoleResource } from './useConsoleResource';

const KEY = 'item-cross-references';
const URL = 'https://console.example/cross-references';
const FALLBACK = 'fallback';
const FRESH = 'fresh cross references';
const STORED = 'stored cross references';
const STALE = 'stale cross references';

const flush = () =>
  act(
    () =>
      new Promise<void>((resolve) => {
        setTimeout(resolve, 10);
      }),
  );

const openItem = (
  cache: ResourceCache<string>,
  reuseInMemoryCopy: boolean = true,
) =>
  renderHook(() =>
    useConsoleResource(cache, KEY, URL, FALLBACK, undefined, reuseInMemoryCopy),
  );

describe('useConsoleResource reuseInMemoryCopy for cross references', () => {
  it('shows in-memory cross references and sends no fetcher call when the item was prefetched or opened earlier in the page session', async () => {
    const cases: Array<{
      name: string;
      warm: (cache: ResourceCache<string>) => Promise<void>;
    }> = [
      {
        name: 'a prefetch',
        warm: async (cache) => {
          cache.prefetch(KEY, URL);
          await waitFor(() => expect(cache.peek(KEY)).toBe(FRESH));
        },
      },
      {
        name: 'an earlier open in the same page session',
        warm: async (cache) => {
          const earlier = openItem(cache);
          await waitFor(() => expect(earlier.result.current.data).toBe(FRESH));
          earlier.unmount();
        },
      },
    ];

    for (const testCase of cases) {
      const fetcher = jest.fn((_url: string) => Promise.resolve(FRESH));
      const cache = new ResourceCache<string>(fetcher);
      await testCase.warm(cache);
      expect({ case: testCase.name, calls: fetcher.mock.calls.length }).toEqual(
        { case: testCase.name, calls: 1 },
      );

      const { result } = openItem(cache);
      await flush();

      expect({ case: testCase.name, data: result.current.data }).toEqual({
        case: testCase.name,
        data: FRESH,
      });
      expect({
        case: testCase.name,
        isLoading: result.current.isLoading,
      }).toEqual({ case: testCase.name, isLoading: false });
      expect({ case: testCase.name, calls: fetcher.mock.calls.length }).toEqual(
        { case: testCase.name, calls: 1 },
      );
    }
  });

  it('fetches once and shows the result when the item is not in memory, with or without a stored local copy', async () => {
    const cases: Array<{
      name: string;
      localCopy: string | undefined;
      expectedDisplayed: string[];
    }> = [
      {
        name: 'with a stored local copy',
        localCopy: STORED,
        expectedDisplayed: [FALLBACK, STORED, FRESH],
      },
      {
        name: 'without a stored local copy',
        localCopy: undefined,
        expectedDisplayed: [FALLBACK, FRESH],
      },
    ];

    for (const testCase of cases) {
      const pending: { resolve: (value: string) => void } = {
        resolve: () => undefined,
      };
      const fetcher = jest.fn(
        (_url: string) =>
          new Promise<string>((resolve) => {
            pending.resolve = resolve;
          }),
      );
      const cache = new ResourceCache<string>(fetcher, () =>
        Promise.resolve(testCase.localCopy),
      );
      const displayed: string[] = [];
      const { result } = renderHook(() => {
        const state = useConsoleResource(
          cache,
          KEY,
          URL,
          FALLBACK,
          undefined,
          true,
        );
        if (displayed.at(-1) !== state.data) {
          displayed.push(state.data);
        }
        return state;
      });

      await waitFor(() => expect(fetcher.mock.calls.length).toBe(1));
      if (testCase.localCopy !== undefined) {
        await waitFor(() =>
          expect(result.current.data).toBe(testCase.localCopy),
        );
      }
      pending.resolve(FRESH);

      await waitFor(() => expect(result.current.data).toBe(FRESH));
      await waitFor(() => expect(result.current.isLoading).toBe(false));

      expect({ case: testCase.name, displayed }).toEqual({
        case: testCase.name,
        displayed: testCase.expectedDisplayed,
      });
      expect({ case: testCase.name, calls: fetcher.mock.calls.length }).toEqual(
        { case: testCase.name, calls: 1 },
      );
    }
  });

  it('sends no fetcher call on a second open of the same item after a prefetch and an open in the same page session', async () => {
    const fetcher = jest.fn((_url: string) => Promise.resolve(FRESH));
    const cache = new ResourceCache<string>(fetcher);

    cache.prefetch(KEY, URL);
    await waitFor(() => expect(cache.peek(KEY)).toBe(FRESH));

    const firstOpen = openItem(cache);
    await flush();
    expect(firstOpen.result.current.data).toBe(FRESH);
    expect(fetcher.mock.calls.length).toBe(1);
    firstOpen.unmount();

    const secondOpen = openItem(cache);
    await flush();
    expect(secondOpen.result.current.data).toBe(FRESH);
    expect(secondOpen.result.current.isLoading).toBe(false);
    expect(fetcher.mock.calls.length).toBe(1);
  });

  it('refreshes an in-memory local copy and shows the confirmed server value when reopening an item', async () => {
    let servedFromLocalCopy = true;
    const fetcher = jest.fn(async (_url: string) => {
      servedFromLocalCopy = false;
      return FRESH;
    });
    const cache = new ResourceCache<string>(
      fetcher,
      undefined,
      () => servedFromLocalCopy,
    );
    cache.seed(KEY, STORED);

    const { result } = openItem(cache);

    await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(result.current.data).toBe(FRESH));

    expect(result.current.isUnconfirmedCopy).toBe(false);
  });

  it('joins a prefetch that is still in flight when the item is opened, sends no second fetcher call, and shows the same data on a later open', async () => {
    const pending: { resolve: (value: string) => void } = {
      resolve: () => undefined,
    };
    const fetcher = jest.fn(
      (_url: string) =>
        new Promise<string>((resolve) => {
          pending.resolve = resolve;
        }),
    );
    const cache = new ResourceCache<string>(fetcher);

    cache.prefetch(KEY, URL);
    expect(fetcher.mock.calls.length).toBe(1);

    const firstOpen = openItem(cache);
    await flush();
    expect(fetcher.mock.calls.length).toBe(1);

    pending.resolve(FRESH);
    await waitFor(() => expect(firstOpen.result.current.data).toBe(FRESH));
    expect(firstOpen.result.current.isLoading).toBe(false);
    expect(fetcher.mock.calls.length).toBe(1);
    firstOpen.unmount();

    const secondOpen = openItem(cache);
    await flush();
    expect(secondOpen.result.current.data).toBe(FRESH);
    expect(fetcher.mock.calls.length).toBe(1);
  });

  it('issues its own fetch and shows the fetched value when the joined prefetch fails', async () => {
    const calls: Array<{
      resolve: (value: string) => void;
      reject: (cause: Error) => void;
    }> = [];
    const fetcher = jest.fn(
      (_url: string) =>
        new Promise<string>((resolve, reject) => {
          calls.push({ resolve, reject });
        }),
    );
    const cache = new ResourceCache<string>(fetcher);

    cache.prefetch(KEY, URL);
    const open = openItem(cache);
    await flush();
    expect(fetcher.mock.calls.length).toBe(1);

    calls[0].reject(new Error('prefetch failed'));
    await waitFor(() => expect(fetcher.mock.calls.length).toBe(2));

    calls[1].resolve(FRESH);
    await waitFor(() => expect(open.result.current.data).toBe(FRESH));
    expect(open.result.current.error).toBeNull();
    expect(open.result.current.isLoading).toBe(false);
    expect(fetcher.mock.calls.length).toBe(2);
  });

  it('never shows a stale prefetch result after invalidation, fetches again on open, and shows the fresh value', async () => {
    const calls: Array<{ resolve: (value: string) => void }> = [];
    const fetcher = jest.fn(
      (_url: string) =>
        new Promise<string>((resolve) => {
          calls.push({ resolve });
        }),
    );
    const cache = new ResourceCache<string>(fetcher);

    cache.prefetch(KEY, URL);
    cache.invalidate(KEY);
    const displayed: string[] = [];
    const { result } = renderHook(() => {
      const state = useConsoleResource(
        cache,
        KEY,
        URL,
        FALLBACK,
        undefined,
        true,
      );
      if (displayed.at(-1) !== state.data) {
        displayed.push(state.data);
      }
      return state;
    });
    await flush();

    calls[0].resolve(STALE);
    await flush();
    expect(displayed).not.toContain(STALE);

    await waitFor(() => expect(fetcher.mock.calls.length).toBe(2));
    calls[1].resolve(FRESH);
    await waitFor(() => expect(result.current.data).toBe(FRESH));
    expect(displayed).not.toContain(STALE);
    expect(fetcher.mock.calls.length).toBe(2);
  });

  it('does not show a joined prefetch result that a mutation superseded while the open waited, and fetches fresh data', async () => {
    const calls: Array<{ resolve: (value: string) => void }> = [];
    const fetcher = jest.fn(
      (_url: string) =>
        new Promise<string>((resolve) => {
          calls.push({ resolve });
        }),
    );
    const cache = new ResourceCache<string>(fetcher);

    cache.prefetch(KEY, URL);
    expect(fetcher.mock.calls.length).toBe(1);

    const displayed: string[] = [];
    const { result } = renderHook(() => {
      const state = useConsoleResource(
        cache,
        KEY,
        URL,
        FALLBACK,
        undefined,
        true,
      );
      if (displayed.at(-1) !== state.data) {
        displayed.push(state.data);
      }
      return state;
    });
    await flush();
    expect(fetcher.mock.calls.length).toBe(1);

    cache.invalidate(KEY);

    calls[0].resolve(STALE);
    await flush();
    expect(displayed).not.toContain(STALE);

    await waitFor(() => expect(fetcher.mock.calls.length).toBe(2));
    calls[1].resolve(FRESH);
    await waitFor(() => expect(result.current.data).toBe(FRESH));
    expect(result.current.isLoading).toBe(false);
    expect(displayed).not.toContain(STALE);
    expect(fetcher.mock.calls.length).toBe(2);
  });
});
