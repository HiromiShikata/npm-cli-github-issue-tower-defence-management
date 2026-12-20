import { act, renderHook, waitFor } from '@testing-library/react';
import { createConsoleRequestPriorityGate } from '../lib/consoleRequestPriorityGate';
import { ResourceCache } from '../lib/resourceCache';
import type { ConsoleComment, ConsoleListItem } from '../logic/types';
import { useConsolePrsTabSummaries } from './useConsolePrsTabSummaries';

const makeItem = (
  projectItemId: string,
  number: number,
  repo = 'owner/repo',
): ConsoleListItem => ({
  number,
  title: `Item ${number}`,
  url: `https://github.com/${repo}/issues/${number}`,
  repo,
  nameWithOwner: repo,
  projectItemId,
  itemId: projectItemId,
  isPr: false,
  story: '',
  status: 'Awaiting Owner',
  agent: null,
  nextActionDate: null,
  nextActionHour: null,
  dependedIssueUrls: [],
  labels: [],
  createdAt: '2026-08-31T00:00:00.000Z',
  relatedOpenPullRequestUrls: [],
});

const AGENT_BODY = `## エグゼクティブサマリ / Executive Summary
タスクのゴール: 一覧のカードにボタンを追加する
残りの作業と判断: レビュー待ち
From: :robot: agent (model)`;

const makeComments = (body: string): ConsoleComment[] => [
  { id: 1, author: 'bot', body, createdAt: '2026-08-31T01:00:00.000Z' },
];

describe('useConsolePrsTabSummaries', () => {
  it('loads six visible summaries concurrently and drains all rows before speculative work', async () => {
    const gate = createConsoleRequestPriorityGate({
      backgroundLimit: 2,
      visibleBackgroundLimit: 6,
    });
    const items = Array.from({ length: 10 }, (_, index) =>
      makeItem(`id-${index}`, index + 1),
    );
    const pending: Array<() => void> = [];
    let active = 0;
    let maxActive = 0;
    const fetcher = jest.fn(
      () =>
        new Promise<ConsoleComment[]>((resolve) => {
          active += 1;
          maxActive = Math.max(maxActive, active);
          pending.push(() => {
            active -= 1;
            resolve(makeComments(AGENT_BODY));
          });
        }),
    );
    const cache = new ResourceCache<ConsoleComment[]>(fetcher);
    const { result } = renderHook(() =>
      useConsolePrsTabSummaries(items, cache, true, gate),
    );

    await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(6));
    expect(maxActive).toBe(6);
    expect(gate.tryStartBackground()).toBeNull();
    for (let iteration = 0; iteration < 100; iteration += 1) {
      await act(async () => {
        for (const resolve of pending.splice(0)) resolve();
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      if (Object.keys(result.current).length === 10) break;
    }
    await waitFor(() => expect(Object.keys(result.current)).toHaveLength(10));
  });

  it('releases speculative work after all uncached row summaries settle', async () => {
    const gate = createConsoleRequestPriorityGate({
      backgroundLimit: 2,
      visibleBackgroundLimit: 6,
    });
    const items = Array.from({ length: 3 }, (_, index) =>
      makeItem(`id-${index}`, index + 1),
    );
    const pending: Array<() => void> = [];
    const fetcher = jest.fn(
      () =>
        new Promise<ConsoleComment[]>((resolve) => {
          pending.push(() => resolve(makeComments(AGENT_BODY)));
        }),
    );
    const cache = new ResourceCache<ConsoleComment[]>(fetcher);
    const { result } = renderHook(() =>
      useConsolePrsTabSummaries(items, cache, true, gate),
    );

    await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(3));
    expect(gate.tryStartBackground()).toBeNull();
    await act(async () => {
      pending.splice(0).forEach((resolve) => {
        resolve();
      });
    });
    await waitFor(() => expect(Object.keys(result.current)).toHaveLength(3));

    const release = gate.tryStartBackground();
    expect(release).not.toBeNull();
    release?.();
  });

  it('allows speculative work immediately when every row is cached', async () => {
    const gate = createConsoleRequestPriorityGate({
      backgroundLimit: 2,
      visibleBackgroundLimit: 6,
    });
    const items = [makeItem('id-1', 1), makeItem('id-2', 2)];
    const fetcher = jest.fn().mockResolvedValue(makeComments(AGENT_BODY));
    const cache = new ResourceCache<ConsoleComment[]>(fetcher);
    items.forEach((item) => {
      cache.seed(`${item.repo}#${item.number}`, makeComments(AGENT_BODY));
    });

    renderHook(() => useConsolePrsTabSummaries(items, cache, true, gate));

    const release = gate.tryStartBackground();
    expect(release).not.toBeNull();
    release?.();
  });

  it('limits background loads and resumes all rows after foreground work settles', async () => {
    const gate = createConsoleRequestPriorityGate({
      backgroundLimit: 2,
      visibleBackgroundLimit: 2,
    });
    const items = Array.from({ length: 10 }, (_, index) =>
      makeItem(`id-${index}`, index + 1),
    );
    const pending: Array<() => void> = [];
    let active = 0;
    let maxActive = 0;
    const fetcher = jest.fn(
      () =>
        new Promise<ConsoleComment[]>((resolve) => {
          active += 1;
          maxActive = Math.max(maxActive, active);
          pending.push(() => {
            active -= 1;
            resolve(makeComments(AGENT_BODY));
          });
        }),
    );
    const cache = new ResourceCache<ConsoleComment[]>(fetcher);
    let resolveForeground!: () => void;
    const foreground = gate.runForeground(
      () =>
        new Promise<void>((resolve) => {
          resolveForeground = resolve;
        }),
    );
    const { result } = renderHook(() =>
      useConsolePrsTabSummaries(items, cache, true, gate),
    );

    await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(0));
    resolveForeground();
    await foreground;
    await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(2));
    expect(maxActive).toBeLessThanOrEqual(2);
    for (let iteration = 0; iteration < 100; iteration += 1) {
      await act(async () => {
        for (const resolve of pending.splice(0)) {
          resolve();
        }
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      expect(maxActive).toBeLessThanOrEqual(2);
      if (Object.keys(result.current).length === 10) break;
    }
    await waitFor(() => expect(Object.keys(result.current)).toHaveLength(10));
    expect(result.current['id-0']).toContain('タスクのゴール:');
  });

  it('aborts in-flight summaries and retries them before other rows', async () => {
    const gate = createConsoleRequestPriorityGate({
      backgroundLimit: 2,
      visibleBackgroundLimit: 2,
    });
    const items = Array.from({ length: 4 }, (_, index) =>
      makeItem(`id-${index}`, index + 1),
    );
    const pending: Array<() => void> = [];
    const signals: Array<AbortSignal | undefined> = [];
    const urls: string[] = [];
    const fetcher = jest.fn((url: string, signal?: AbortSignal) => {
      urls.push(url);
      signals.push(signal);
      return new Promise<ConsoleComment[]>((resolve) => {
        pending.push(() => resolve(makeComments(AGENT_BODY)));
      });
    });
    const cache = new ResourceCache<ConsoleComment[]>(fetcher);
    const { result } = renderHook(() =>
      useConsolePrsTabSummaries(items, cache, true, gate),
    );
    await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(2));
    let resolveForeground!: () => void;
    const foreground = gate.runForeground(
      () =>
        new Promise<void>((resolve) => {
          resolveForeground = resolve;
        }),
    );
    await waitFor(() =>
      expect(signals.every((signal) => signal?.aborted)).toBe(true),
    );
    resolveForeground();
    await foreground;
    await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(4));
    expect(urls.slice(2)).toEqual(urls.slice(0, 2));
    for (let iteration = 0; iteration < 100; iteration += 1) {
      await act(async () => {
        pending.splice(0).forEach((resolve) => {
          resolve();
        });
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      if (Object.keys(result.current).length === 4) break;
    }
    await waitFor(() => expect(Object.keys(result.current)).toHaveLength(4));
    expect(
      Object.values(result.current).every((summary) => summary !== null),
    ).toBe(true);
  });

  it('returns an empty map and makes no requests when disabled', () => {
    const fetcher = jest.fn().mockResolvedValue([]);
    const cache = new ResourceCache<ConsoleComment[]>(fetcher);
    const items = [makeItem('id-1', 1)];

    const { result } = renderHook(() =>
      useConsolePrsTabSummaries(items, cache, false),
    );

    expect(result.current).toEqual({});
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('fetches comments and returns extracted summary for each item', async () => {
    const item1 = makeItem('id-1', 1);
    const item2 = makeItem('id-2', 2);
    const fetcher = jest.fn().mockResolvedValue(makeComments(AGENT_BODY));
    const cache = new ResourceCache<ConsoleComment[]>(fetcher);

    const { result } = renderHook(() =>
      useConsolePrsTabSummaries([item1, item2], cache, true),
    );

    await waitFor(() => {
      expect(Object.keys(result.current).length).toBe(2);
    });

    expect(result.current['id-1']).toContain('タスクのゴール:');
    expect(result.current['id-2']).toContain('タスクのゴール:');
  });

  it('returns the full comment body for an item whose last comment has no executive summary', async () => {
    const item = makeItem('id-1', 1);
    const fetcher = jest
      .fn()
      .mockResolvedValue(makeComments('No summary here.'));
    const cache = new ResourceCache<ConsoleComment[]>(fetcher);

    const { result } = renderHook(() =>
      useConsolePrsTabSummaries([item], cache, true),
    );

    await waitFor(() => {
      expect('id-1' in result.current).toBe(true);
    });

    expect(result.current['id-1']).toBe('No summary here.');
  });

  it('sets null when the fetch fails', async () => {
    const item = makeItem('id-1', 1);
    const fetcher = jest.fn().mockRejectedValue(new Error('network error'));
    const cache = new ResourceCache<ConsoleComment[]>(fetcher);

    const { result } = renderHook(() =>
      useConsolePrsTabSummaries([item], cache, true),
    );

    await waitFor(() => {
      expect('id-1' in result.current).toBe(true);
    });

    expect(result.current['id-1']).toBeNull();
  });

  it('uses cached comments without a new fetch', async () => {
    const item = makeItem('id-1', 1);
    const fetcher = jest.fn().mockResolvedValue([]);
    const cache = new ResourceCache<ConsoleComment[]>(fetcher);
    cache.seed(`${item.repo}#${item.number}`, makeComments(AGENT_BODY));

    const { result } = renderHook(() =>
      useConsolePrsTabSummaries([item], cache, true),
    );

    await waitFor(() => {
      expect('id-1' in result.current).toBe(true);
    });

    expect(fetcher).not.toHaveBeenCalled();
    expect(result.current['id-1']).toContain('タスクのゴール:');
  });

  it('updates a shown summary when the detail fetch refreshes the shared comments cache', async () => {
    const gate = createConsoleRequestPriorityGate({ backgroundLimit: 2 });
    const item = makeItem('id-1', 1);
    const cache = new ResourceCache<ConsoleComment[]>(async () =>
      makeComments('Newer comment from the detail fetch'),
    );
    cache.seed('owner/repo#1', makeComments('Stale comment'));
    const { result } = renderHook(() =>
      useConsolePrsTabSummaries([item], cache, true, gate),
    );
    await waitFor(() => expect(result.current['id-1']).toBe('Stale comment'));
    await act(async () => {
      await cache.refresh('owner/repo#1', item.url);
    });
    await waitFor(() =>
      expect(result.current['id-1']).toBe(
        'Newer comment from the detail fetch',
      ),
    );
  });

  it('keeps the newer summary when an older summary load resolves after the detail refresh', async () => {
    const gate = createConsoleRequestPriorityGate({ backgroundLimit: 2 });
    const item = makeItem('id-1', 1);
    const stableItems = [item];
    const resolvers: Array<() => void> = [];
    let serverBody = 'Older comment';
    const cache = new ResourceCache<ConsoleComment[]>(
      () =>
        new Promise<ConsoleComment[]>((resolve) => {
          const captured = serverBody;
          resolvers.push(() => resolve(makeComments(captured)));
        }),
    );
    const { result } = renderHook(() =>
      useConsolePrsTabSummaries(stableItems, cache, true, gate),
    );
    await waitFor(() => expect(resolvers).toHaveLength(1));
    serverBody = 'Newer comment';
    let refreshed: Promise<ConsoleComment[]> | undefined;
    act(() => {
      refreshed = cache.refresh('owner/repo#1', item.url);
    });
    resolvers[1]();
    await act(async () => {
      await refreshed;
    });
    await waitFor(() => expect(result.current['id-1']).toBe('Newer comment'));
    await act(async () => {
      resolvers[0]();
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(result.current['id-1']).toBe('Newer comment');
  });
});
