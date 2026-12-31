import 'fake-indexeddb/auto';
import { cleanup, renderHook, waitFor } from '@testing-library/react';
import { IDBFactory } from 'fake-indexeddb';
import {
  CONSOLE_SERVER_REACHABLE_EVENT,
  type ServerReachableDetail,
} from '../lib/consoleApi';
import {
  forgetInFlightConsoleListRequests,
  useConsoleTabData,
} from './useConsoleTabData';

jest.mock('../lib/clientDiagnostics', () => ({
  recordClientDiagnostic: jest.fn(),
}));

const listsResponse = {
  revision: 1,
  mode: 'full' as const,
  tabs: {},
  removedTabs: [],
};

const detailsResponse = {
  revision: 1,
  mode: 'full' as const,
  details: [],
  removedDetails: [],
  nextOffset: null,
};

const installFetch = (responseFor: (url: string) => Response): jest.Mock =>
  jest.fn((url: string) => Promise.resolve(responseFor(url)));

const jsonResponse = (payload: unknown, status = 200): Response =>
  ({
    ok: status >= 200 && status < 300,
    status,
    json: async () => payload,
  }) as Response;

const collectReachabilityEvents = (): {
  events: ServerReachableDetail[];
  stop: () => void;
} => {
  const events: ServerReachableDetail[] = [];
  const listener = (event: Event): void => {
    if (!(event instanceof CustomEvent)) return;
    events.push(event.detail as ServerReachableDetail);
  };
  window.addEventListener(CONSOLE_SERVER_REACHABLE_EVENT, listener);
  return {
    events,
    stop: () =>
      window.removeEventListener(CONSOLE_SERVER_REACHABLE_EVENT, listener),
  };
};

describe('useConsoleTabData server reachability announcements', () => {
  beforeEach(() => {
    globalThis.indexedDB = new IDBFactory();
    forgetInFlightConsoleListRequests();
    (globalThis as Record<string, unknown>).__consoleRawFetchForTest = true;
  });

  afterEach(() => {
    (globalThis as Record<string, unknown>).__consoleRawFetchForTest = false;
    cleanup();
    jest.restoreAllMocks();
  });

  it('announces successful lists and details reads with numeric request start times', async () => {
    global.fetch = installFetch((url) =>
      url.includes('/details')
        ? jsonResponse(detailsResponse)
        : jsonResponse(listsResponse),
    ) as unknown as typeof fetch;
    const reachability = collectReachabilityEvents();

    renderHook(() => useConsoleTabData('acme'));

    await waitFor(() =>
      expect(
        (global.fetch as jest.Mock).mock.calls.some(([url]) =>
          String(url).includes('/details'),
        ),
      ).toBe(true),
    );
    await waitFor(() => expect(reachability.events).toHaveLength(2));

    expect(reachability.events).toEqual([
      { requestStartedAt: expect.any(Number) },
      { requestStartedAt: expect.any(Number) },
    ]);
    reachability.stop();
  });

  it.each([
    ['network error', () => Promise.reject(new TypeError('Network down'))],
    [
      'HTTP 500',
      () => Promise.resolve(jsonResponse({ error: 'Server error' }, 500)),
    ],
  ])('does not announce a failed lists read: %s', async (_label, response) => {
    global.fetch = jest.fn(() => response()) as unknown as typeof fetch;
    const reachability = collectReachabilityEvents();

    renderHook(() => useConsoleTabData('acme'));

    await waitFor(() =>
      expect((global.fetch as jest.Mock).mock.calls).toHaveLength(1),
    );
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(reachability.events).toHaveLength(0);
    reachability.stop();
  });
});
