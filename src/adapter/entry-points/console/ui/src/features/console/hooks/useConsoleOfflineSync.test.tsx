import { renderHook, waitFor } from '@testing-library/react';
import { useConsoleOfflineSync } from './useConsoleOfflineSync';

const syncPayload = {
  schemaVersion: 1 as const,
  pjcode: 'acme',
  syncedAt: '2026-12-19T06:04:00.000Z',
  lists: {},
  details: [],
  revision: 1,
  sinceRevision: null,
  detailProjectItemIds: [],
  completeness: { itemCount: 0, commentsCompleteCount: 0 },
};

describe('useConsoleOfflineSync', () => {
  it('uses global fetch by default, writes the sync payload, and notifies readers after the write', async () => {
    const callOrder: string[] = [];
    const listener = jest.fn(() => callOrder.push('listener'));
    const replaceSync = jest.fn(async () => {
      callOrder.push('replaceSync');
      listener();
    });
    const subscribe = jest.fn(() => () => undefined);
    const store = { replaceSync, subscribe } as never;
    const fetchSpy = jest.fn().mockImplementation(
      async () =>
        new Response(JSON.stringify(syncPayload), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
    );
    const priorFetch = globalThis.fetch;
    globalThis.fetch = fetchSpy;

    try {
      renderHook(() =>
        useConsoleOfflineSync({
          store,
          baseUrl: 'https://console.example/',
          pjcode: 'acme',
        }),
      );
      await waitFor(() =>
        expect(replaceSync).toHaveBeenCalledWith(syncPayload),
      );
      expect(fetchSpy).toHaveBeenCalledWith(
        '/projects/acme/workflow-blocker/list.json',
        undefined,
      );
      expect(subscribe).toHaveBeenCalled();
      expect(callOrder).toEqual(['replaceSync', 'listener']);
    } finally {
      globalThis.fetch = priorFetch;
    }
  });

  it('warns and stores nothing when the server answers with an HTTP error', async () => {
    const replaceSync = jest.fn(async () => undefined);
    const store = {
      replaceSync,
      subscribe: jest.fn(() => () => undefined),
    } as never;
    const warn = jest
      .spyOn(console, 'warn')
      .mockImplementation(() => undefined);
    const fetchFn = jest.fn(
      async () =>
        ({ ok: false, status: 503, json: async () => ({}) }) as Response,
    );
    try {
      renderHook(() =>
        useConsoleOfflineSync({
          store,
          baseUrl: 'https://console.example',
          pjcode: 'acme',
          fetchFn,
        }),
      );
      await waitFor(() => expect(warn).toHaveBeenCalled());
      expect(replaceSync).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  it.each([
    {
      meta: {
        syncedAt: '2026-12-19T06:00:00.000Z',
        itemCount: 1,
        commentsCompleteCount: 1,
        revision: 7,
      },
      expectedSince: 7,
    },
    { meta: null, expectedSince: null },
  ])(
    'passes the stored revision $expectedSince when refreshing sync data',
    async ({ meta, expectedSince }) => {
      const replaceSync = jest.fn(async () => undefined);
      const store = {
        replaceSync,
        readSyncMeta: jest.fn(async () => meta),
        subscribe: jest.fn(() => () => undefined),
      } as never;
      const fetchFn = jest.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/sync.json'))
          return new Response(JSON.stringify(syncPayload), { status: 200 });
        return new Response(JSON.stringify({ items: [] }), { status: 200 });
      });

      renderHook(() =>
        useConsoleOfflineSync({
          store,
          baseUrl: 'https://console.example',
          pjcode: 'acme',
          fetchFn,
        }),
      );
      await waitFor(() => expect(replaceSync).toHaveBeenCalled());
      const syncCall = fetchFn.mock.calls.find(([input]) =>
        String(input).includes('/sync.json'),
      );
      expect(syncCall?.[0]).toBe(
        expectedSince === null
          ? 'https://console.example/projects/acme/sync.json'
          : `https://console.example/projects/acme/sync.json?since=${expectedSince}`,
      );
    },
  );
});

describe('useConsoleOfflineSync unchanged responses', () => {
  it('passes the stored syncTag and does not warn or replace on 304', async () => {
    const replaceSync = jest.fn(async () => undefined);
    const warn = jest
      .spyOn(console, 'warn')
      .mockImplementation(() => undefined);
    const store = {
      replaceSync,
      readSyncMeta: jest.fn(async () => ({
        syncedAt: '2026-12-19T06:00:00.000Z',
        itemCount: 0,
        commentsCompleteCount: 0,
        revision: 7,
        syncTag: '7:no-timer',
      })),
      subscribe: jest.fn(() => () => undefined),
    } as never;
    const fetchFn = jest.fn(async (...args: Parameters<typeof fetch>) => {
      expect(args).toEqual([
        'https://console.example/projects/acme/sync.json?since=7',
        { headers: { 'If-None-Match': '"7:no-timer"' } },
      ]);
      return new Response(null, { status: 304 });
    });
    const { unmount } = renderHook(() =>
      useConsoleOfflineSync({
        store,
        baseUrl: 'https://console.example',
        pjcode: 'acme',
        fetchFn,
      }),
    );
    try {
      await waitFor(() => expect(fetchFn).toHaveBeenCalled());
      expect(warn).not.toHaveBeenCalled();
      expect(replaceSync).not.toHaveBeenCalled();
    } finally {
      unmount();
      warn.mockRestore();
    }
  });
});
