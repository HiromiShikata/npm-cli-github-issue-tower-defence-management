import 'fake-indexeddb/auto';
import '@testing-library/jest-dom';
import {
  setPersistedConsoleActionsForStory,
  whenPersistedWritesSettled,
} from './src/features/console/hooks/consoleActionDelivery';
import { durableSubmitQueueStore } from './src/features/console/lib/durableSubmitQueueStore';

const consoleTabs = [
  'workflow-blocker',
  'prs',
  'triage',
  'unread',
  'failed-preparation',
  'todo-by-human',
  'stories',
];

const installSyncPayloadAdapter = (): void => {
  let fetchImplementation = globalThis.fetch;
  Object.defineProperty(globalThis, 'fetch', {
    configurable: true,
    get: () => fetchImplementation,
    set: (next: typeof fetch) => {
      const original = next;
      fetchImplementation = (async (
        input: RequestInfo | URL,
        init?: RequestInit,
      ) => {
        const path = new URL(String(input), window.location.origin).pathname;
        const match = path.match(/^\/projects\/([^/]+)\/sync\.json$/);
        if (match === null) return original(input, init);
        const pjcode = match[1];
        const lists: Record<string, unknown> = {};
        for (const tab of consoleTabs) {
          const response = await original(
            `${window.location.origin}/projects/${pjcode}/${tab}/list.json`,
            init,
          );
          if (!response.ok) return response;
          lists[tab] = await response.json();
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({
            schemaVersion: 1,
            pjcode,
            syncedAt: new Date().toISOString(),
            lists,
            details: [],
            completeness: { itemCount: 0, commentsCompleteCount: 0 },
          }),
        } as Response;
      }) as typeof fetch;
    },
  });
};

installSyncPayloadAdapter();

if (typeof globalThis.structuredClone === 'undefined') {
  Object.defineProperty(globalThis, 'structuredClone', {
    value: <T>(value: T): T => value,
    configurable: true,
  });
}

beforeEach(async () => {
  await whenPersistedWritesSettled();
  const stored = await durableSubmitQueueStore.listActions();
  await Promise.all(
    stored.map((action) => durableSubmitQueueStore.removeAction(action.id)),
  );
  setPersistedConsoleActionsForStory([]);
});
