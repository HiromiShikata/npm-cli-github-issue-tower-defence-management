import { act, renderHook, waitFor } from '@testing-library/react';
import { ResourceCache } from '../lib/resourceCache';
import { useConsoleResource } from './useConsoleResource';

const KEY = 'item-cross-references';
const URL = 'https://console.example/cross-references';
const FALLBACK = 'fallback';
const FRESH = 'fresh cross references';
const STORED = 'stored cross references';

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
    useConsoleResource(
      cache,
      KEY,
      URL,
      FALLBACK,
      undefined,
      reuseInMemoryCopy,
    ),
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
      expect({ case: testCase.name, isLoading: result.current.isLoading }).toEqual(
        { case: testCase.name, isLoading: false },
      );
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
      const fetcher = jest.fn(
        (_url: string) =>
          new Promise<string>((resolve) => {
            setTimeout(() => resolve(FRESH), 10);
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
});
