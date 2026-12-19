import { act, renderHook, waitFor } from '@testing-library/react';
import { ResourceCache } from '../lib/resourceCache';
import { useConsoleResource } from './useConsoleResource';

const createPendingFetch = () => {
  const resolvers: Array<(value: string) => void> = [];
  const fetcher = jest.fn(
    () =>
      new Promise<string>((resolve) => {
        resolvers.push(resolve);
      }),
  );
  return { fetcher, resolvers };
};

const renderRecordingLoading = (cache: ResourceCache<string>) => {
  const loadingByRender: boolean[] = [];
  const rendered = renderHook(() => {
    const state = useConsoleResource(cache, 'k', 'u', 'fallback');
    loadingByRender.push(state.isLoading);
    return state;
  });
  return { ...rendered, loadingByRender };
};

describe('useConsoleResource instant copy display', () => {
  it('shows the in-memory copy at once, never reports loading, and replaces it in place with the fresh response', async () => {
    const { fetcher, resolvers } = createPendingFetch();
    const cache = new ResourceCache<string>(fetcher);
    cache.seed('k', 'cached comments');
    const { result, loadingByRender } = renderRecordingLoading(cache);

    expect(result.current.isLoading).toBe(false);
    expect(result.current.data).toBe('cached comments');
    await waitFor(() => expect(resolvers.length).toBeGreaterThan(0));
    expect(result.current.isLoading).toBe(false);
    expect(result.current.data).toBe('cached comments');

    act(() => resolvers[0]('fresh comments'));
    await waitFor(() => expect(result.current.data).toBe('fresh comments'));
    expect(loadingByRender.every((loading) => !loading)).toBe(true);
  });

  it('shows the stored copy as soon as it is read while the network is slow, then replaces it with the fresh response', async () => {
    const { fetcher, resolvers } = createPendingFetch();
    const cache = new ResourceCache<string>(fetcher, async () => 'stored copy');
    const { result, loadingByRender } = renderRecordingLoading(cache);

    await waitFor(() => expect(result.current.data).toBe('stored copy'));
    expect(result.current.isLoading).toBe(false);
    const rendersWhenStoredCopyShown = loadingByRender.length;

    await waitFor(() => expect(resolvers.length).toBeGreaterThan(0));
    act(() => resolvers[0]('fresh from network'));
    await waitFor(() => expect(result.current.data).toBe('fresh from network'));
    expect(result.current.isLoading).toBe(false);
    expect(
      loadingByRender.slice(rendersWhenStoredCopyShown - 1).includes(true),
    ).toBe(false);
  });

  it('reports loading until the fetch settles when no copy exists anywhere', async () => {
    const { fetcher, resolvers } = createPendingFetch();
    const cache = new ResourceCache<string>(fetcher, async () => undefined);
    const { result } = renderRecordingLoading(cache);

    expect(result.current.isLoading).toBe(true);
    await waitFor(() => expect(resolvers.length).toBeGreaterThan(0));
    expect(result.current.isLoading).toBe(true);
    expect(result.current.data).toBe('fallback');

    act(() => resolvers[0]('first value'));
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.data).toBe('first value');
  });

  it('keeps the stored copy and flags it unconfirmed when the network fails', async () => {
    const cache = new ResourceCache<string>(
      async () => {
        throw new Error('server unreachable');
      },
      async () => 'stored copy',
    );
    const { result } = renderRecordingLoading(cache);

    await waitFor(() => expect(result.current.isUnconfirmedCopy).toBe(true));
    expect(result.current.data).toBe('stored copy');
    expect(result.current.isLoading).toBe(false);
    expect(result.current.error).toBeNull();
  });
});
