import { renderHook, waitFor } from '@testing-library/react';
import { useConsoleOfflineSync } from './useConsoleOfflineSync';

const syncPayload = {
  schemaVersion: 1 as const,
  pjcode: 'acme',
  syncedAt: '2026-12-19T06:04:00.000Z',
  lists: {},
  details: [],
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
});
