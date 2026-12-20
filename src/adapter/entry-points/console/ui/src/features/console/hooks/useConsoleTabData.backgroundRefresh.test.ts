import { act, cleanup, renderHook } from '@testing-library/react';
import { sharedConsoleImagePrefetcher } from '../lib/consoleImagePrefetch';
import { sharedConsoleRequestPriorityGate } from '../lib/consoleRequestPriorityGate';
import { CONSOLE_LIST_READ_TIMEOUT_MS } from '../lib/consoleTimings';
import { CONSOLE_TABS } from '../logic/types';
import {
  CONSOLE_TAB_REFRESH_INTERVAL_MS,
  forgetInFlightConsoleListRequests,
  refreshProjectTabsToCache,
  useConsoleTabData,
} from './useConsoleTabData';

const payload = {
  pjcode: 'acme',
  generatedAt: '2026-06-19T00:00:00.000Z',
  statusOptions: [],
  storyColors: {},
  items: [],
};

const respondOk = () => ({ ok: true, status: 200, json: async () => payload });

const respondListsChanged = () => ({
  ok: true,
  status: 200,
  json: async () => ({
    revision: 1,
    resetRequired: false,
    changedTabs: CONSOLE_TABS.map((tab) => tab.name),
  }),
});

const respondListsUnchanged = () => ({
  ok: true,
  status: 200,
  json: async () => ({
    revision: 1,
    resetRequired: false,
    changedTabs: [],
  }),
});

const flush = async (milliseconds: number): Promise<void> => {
  await act(async () => {
    await jest.advanceTimersByTimeAsync(milliseconds);
  });
};

describe('background list refresh', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    forgetInFlightConsoleListRequests();
    localStorage.clear();
  });

  afterEach(async () => {
    cleanup();
    await jest.advanceTimersByTimeAsync(CONSOLE_LIST_READ_TIMEOUT_MS);
    jest.useRealTimers();
  });

  it('does not start a periodic refresh while an opened item read is pending', async () => {
    const fetchMock = jest.fn(async (url: string) =>
      url.includes('/lists') ? respondListsChanged() : respondOk(),
    );
    global.fetch = fetchMock as unknown as typeof fetch;
    renderHook(() => useConsoleTabData('acme'));
    await flush(0);
    const callsAfterStartup = fetchMock.mock.calls.length;
    await flush(CONSOLE_TAB_REFRESH_INTERVAL_MS - 5000);

    let settleForeground: (() => void) | undefined;
    const foreground = sharedConsoleRequestPriorityGate.runForeground(
      () =>
        new Promise<void>((resolve) => {
          settleForeground = resolve;
        }),
    );
    await flush(10000);
    const callsWhilePending = fetchMock.mock.calls.length;

    settleForeground?.();
    await foreground;
    await flush(CONSOLE_TAB_REFRESH_INTERVAL_MS);

    expect({
      startup: callsAfterStartup,
      whilePending: callsWhilePending,
      afterSettle: fetchMock.mock.calls.length,
    }).toEqual({
      startup: CONSOLE_TABS.length,
      whilePending: CONSOLE_TABS.length,
      afterSettle: CONSOLE_TABS.length * 2 + 1,
    });
  });

  it('keeps at most one request in flight per list when a refresh outlasts the interval', async () => {
    let stalled = false;
    const inFlightByUrl = new Map<string, number>();
    let maxInFlight = 0;
    const fetchMock = jest.fn(async (url: string, init?: RequestInit) => {
      if (!stalled) {
        return respondOk();
      }
      const count = (inFlightByUrl.get(url) ?? 0) + 1;
      inFlightByUrl.set(url, count);
      maxInFlight = Math.max(maxInFlight, count);
      return new Promise<never>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          inFlightByUrl.set(url, (inFlightByUrl.get(url) ?? 1) - 1);
          reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
        });
      });
    });
    global.fetch = fetchMock as unknown as typeof fetch;
    renderHook(() => useConsoleTabData('acme'));
    await flush(0);
    stalled = true;

    await flush(CONSOLE_TAB_REFRESH_INTERVAL_MS * 5);

    expect(maxInFlight).toBe(1);
  });

  it('does not retry a failed list load while an opened item read is pending and retries once it settles', async () => {
    let failing = true;
    const fetchMock = jest.fn(async () => {
      if (failing) {
        throw new TypeError('Failed to fetch');
      }
      return respondOk();
    });
    global.fetch = fetchMock as unknown as typeof fetch;
    renderHook(() => useConsoleTabData('acme'));
    await flush(0);

    let settleForeground: (() => void) | undefined;
    const foreground = sharedConsoleRequestPriorityGate.runForeground(
      () =>
        new Promise<void>((resolve) => {
          settleForeground = resolve;
        }),
    );
    const callsAtTick = fetchMock.mock.calls.length;
    await flush(15000);
    const callsWhilePending = fetchMock.mock.calls.length;
    failing = false;
    settleForeground?.();
    await foreground;
    await flush(0);

    expect({
      retriedWhilePending: callsWhilePending - callsAtTick,
      retriedAfterSettle: fetchMock.mock.calls.length - callsWhilePending,
    }).toEqual({
      retriedWhilePending: 0,
      retriedAfterSettle: CONSOLE_TABS.length,
    });
  });

  it('holds back item detail prefetch while a periodic list refresh is in flight', async () => {
    let stalled = false;
    const answerList: Array<() => void> = [];
    const fetchMock = jest.fn(async (url: string) => {
      if (!stalled) {
        return url.split('?')[0].endsWith('/lists')
          ? respondListsUnchanged()
          : respondOk();
      }
      return new Promise((resolve) => {
        answerList.push(() =>
          resolve(
            url.split('?')[0].endsWith('/lists')
              ? respondListsUnchanged()
              : respondOk(),
          ),
        );
      });
    });
    global.fetch = fetchMock as unknown as typeof fetch;
    renderHook(() => useConsoleTabData('acme'));
    await flush(0);
    stalled = true;
    await flush(CONSOLE_TAB_REFRESH_INTERVAL_MS);

    const detailPrefetchSlotWhileListInFlight =
      sharedConsoleRequestPriorityGate.tryStartBackground();
    stalled = false;
    for (const answer of answerList) {
      answer();
    }
    await flush(0);
    const slotAfterList = sharedConsoleRequestPriorityGate.tryStartBackground();
    slotAfterList?.();

    expect({
      whileListInFlight: detailPrefetchSlotWhileListInFlight,
      afterList: slotAfterList !== null,
    }).toEqual({ whileListInFlight: null, afterList: true });
  });

  it('holds back item detail prefetch while a retried list load is in flight', async () => {
    let failing = true;
    const answerList: Array<() => void> = [];
    const fetchMock = jest.fn(async (url: string) => {
      if (failing) {
        throw new TypeError('Failed to fetch');
      }
      return new Promise((resolve) => {
        answerList.push(() =>
          resolve(
            url.split('?')[0].endsWith('/lists')
              ? respondListsUnchanged()
              : respondOk(),
          ),
        );
      });
    });
    global.fetch = fetchMock as unknown as typeof fetch;
    renderHook(() => useConsoleTabData('acme'));
    await flush(0);
    failing = false;
    await flush(1000);

    const slotWhileRetryInFlight =
      sharedConsoleRequestPriorityGate.tryStartBackground();
    for (const answer of answerList) {
      answer();
    }
    await flush(0);
    const slotAfterRetry =
      sharedConsoleRequestPriorityGate.tryStartBackground();
    slotAfterRetry?.();

    expect({
      whileRetryInFlight: slotWhileRetryInFlight,
      afterRetry: slotAfterRetry !== null,
    }).toEqual({ whileRetryInFlight: null, afterRetry: true });
  });

  it('lets no item detail prefetch start in the gap between a foreground read settling and a held-back list load starting', async () => {
    let failing = true;
    const answerList: Array<() => void> = [];
    global.fetch = jest.fn(async () => {
      if (failing) {
        throw new TypeError('Failed to fetch');
      }
      return new Promise((resolve) => {
        answerList.push(() => resolve(respondOk()));
      });
    }) as unknown as typeof fetch;
    renderHook(() => useConsoleTabData('acme'));
    await flush(0);
    let settleForeground: (() => void) | undefined;
    const foreground = sharedConsoleRequestPriorityGate.runForeground(
      () =>
        new Promise<void>((resolve) => {
          settleForeground = resolve;
        }),
    );
    await flush(1000);
    failing = false;
    const detailPrefetchStarts: boolean[] = [];
    const stopObserving = sharedConsoleRequestPriorityGate.onBackgroundMayStart(
      () => {
        const slot = sharedConsoleRequestPriorityGate.tryStartBackground();
        detailPrefetchStarts.push(slot !== null);
        slot?.();
      },
    );

    settleForeground?.();
    await foreground;
    await flush(0);
    stopObserving();
    for (const answer of answerList) {
      answer();
    }
    await flush(0);

    expect(detailPrefetchStarts.includes(true)).toBe(false);
  });

  it('records the time of the last successful refresh and exposes it', async () => {
    jest.setSystemTime(new Date('2026-06-19T10:00:00.000Z'));
    global.fetch = jest.fn(async () => respondOk()) as unknown as typeof fetch;
    const { result } = renderHook(() => useConsoleTabData('acme'));
    expect(result.current.lastRefreshedAt).toBeNull();
    await flush(0);

    expect(result.current.lastRefreshedAt).toBe(
      new Date('2026-06-19T10:00:00.000Z').getTime(),
    );
  });

  it('keeps the previous refresh time when the refresh fails', async () => {
    jest.setSystemTime(new Date('2026-06-19T10:00:00.000Z'));
    localStorage.setItem(
      'console-last-refresh-at:acme',
      String(new Date('2026-06-19T09:00:00.000Z').getTime()),
    );
    global.fetch = jest.fn(async () => {
      throw new TypeError('Failed to fetch');
    }) as unknown as typeof fetch;
    const { result } = renderHook(() => useConsoleTabData('acme'));
    await flush(0);

    expect(result.current.lastRefreshedAt).toBe(
      new Date('2026-06-19T09:00:00.000Z').getTime(),
    );
  });
});

describe('refreshProjectTabsToCache', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    forgetInFlightConsoleListRequests();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('shares one in-flight refresh per project', async () => {
    const fetchMock = jest.fn(async () => respondOk());
    global.fetch = fetchMock as unknown as typeof fetch;

    await Promise.all([
      refreshProjectTabsToCache('beta'),
      refreshProjectTabsToCache('beta'),
    ]);

    expect(fetchMock.mock.calls.length).toBe(CONSOLE_TABS.length);
  });

  it('reports the item URLs of a fully refreshed background project to the image protection', async () => {
    const itemUrl = 'https://github.com/o/r/issues/7';
    const withItem = { ...payload, items: [{ url: itemUrl }] };
    global.fetch = jest.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => withItem,
    })) as unknown as typeof fetch;
    const report = jest.spyOn(
      sharedConsoleImagePrefetcher,
      'setBackgroundBoardItemUrls',
    );

    await refreshProjectTabsToCache('beta');

    expect(report).toHaveBeenCalledWith('beta', [itemUrl]);
    report.mockRestore();
  });

  it('adds the items of the tabs that refreshed, without replacing the board, when one tab fails', async () => {
    const itemUrl = 'https://github.com/o/r/issues/8';
    const withItem = { ...payload, items: [{ url: itemUrl }] };
    let calls = 0;
    global.fetch = jest.fn(async () => {
      calls += 1;
      if (calls === 1) throw new Error('network down');
      return { ok: true, status: 200, json: async () => withItem };
    }) as unknown as typeof fetch;
    const replace = jest.spyOn(
      sharedConsoleImagePrefetcher,
      'setBackgroundBoardItemUrls',
    );
    const add = jest.spyOn(
      sharedConsoleImagePrefetcher,
      'addBackgroundBoardItemUrls',
    );
    const consoleError = jest
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);

    await refreshProjectTabsToCache('gamma');

    expect(replace).not.toHaveBeenCalled();
    expect(add).toHaveBeenCalledWith('gamma', [itemUrl]);
    replace.mockRestore();
    add.mockRestore();
    consoleError.mockRestore();
  });

  it('does not start while an opened item read is pending', async () => {
    const fetchMock = jest.fn(async () => respondOk());
    global.fetch = fetchMock as unknown as typeof fetch;
    let settleForeground: (() => void) | undefined;
    const foreground = sharedConsoleRequestPriorityGate.runForeground(
      () =>
        new Promise<void>((resolve) => {
          settleForeground = resolve;
        }),
    );

    await refreshProjectTabsToCache('beta');
    settleForeground?.();
    await foreground;

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('holds back item detail prefetch while a background project refresh is in flight', async () => {
    const answerList: Array<() => void> = [];
    global.fetch = jest.fn(
      (url: string) =>
        new Promise((resolve) => {
          answerList.push(() =>
            resolve(
              url.split('?')[0].endsWith('/lists')
                ? respondListsUnchanged()
                : respondOk(),
            ),
          );
        }),
    ) as unknown as typeof fetch;

    const refreshing = refreshProjectTabsToCache('beta');
    const slotWhileRefreshing =
      sharedConsoleRequestPriorityGate.tryStartBackground();
    for (const answer of answerList) {
      answer();
    }
    await refreshing;
    const slotAfterRefresh =
      sharedConsoleRequestPriorityGate.tryStartBackground();
    slotAfterRefresh?.();

    expect({
      whileRefreshing: slotWhileRefreshing,
      afterRefresh: slotAfterRefresh !== null,
    }).toEqual({ whileRefreshing: null, afterRefresh: true });
  });

  it('gives up on a stalled list request after its timeout', async () => {
    const fetchMock = jest.fn(
      (_url: string, init?: RequestInit) =>
        new Promise<never>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
          });
        }),
    );
    global.fetch = fetchMock as unknown as typeof fetch;
    const consoleError = jest
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);

    const refreshing = refreshProjectTabsToCache('beta');
    await jest.advanceTimersByTimeAsync(120000);
    await refreshing;

    expect(consoleError).toHaveBeenCalledTimes(CONSOLE_TABS.length);
    consoleError.mockRestore();
  });
});
