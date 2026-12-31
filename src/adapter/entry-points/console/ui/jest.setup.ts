import { createSubmitRemovalAuditRecord } from './src/features/console/lib/clientDiagnostics';
import 'fake-indexeddb/auto';
import '@testing-library/jest-dom';
import {
  setPersistedConsoleActionsForStory,
  whenPersistedWritesSettled,
} from './src/features/console/hooks/consoleActionDelivery';
import { durableSubmitQueueStore } from './src/features/console/lib/durableSubmitQueueStore';
import { clearConsoleDeviceStore } from './src/features/console/lib/consoleDeviceStore';
import { forgetInFlightConsoleListRequests } from './src/features/console/lib/consoleInFlightRequests';
import { forgetInFlightConsoleOperations } from './src/features/console/lib/consoleApi';

if (typeof globalThis.structuredClone === 'undefined') {
  Object.defineProperty(globalThis, 'structuredClone', {
    value: <T>(value: T): T => value,
    configurable: true,
  });
}

afterEach(async () => {
  jest.useRealTimers();
  for (let tick = 0; tick < 20; tick += 1) {
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  }
});

beforeEach(async () => {
  forgetInFlightConsoleListRequests();
  forgetInFlightConsoleOperations();
  await clearConsoleDeviceStore();
  await whenPersistedWritesSettled();
  const stored = await durableSubmitQueueStore.listActions();
  await Promise.all(
    stored.map((action) =>
      durableSubmitQueueStore.removeAction(
        action.id,
        createSubmitRemovalAuditRecord(action.id, 'test'),
      ),
    ),
  );
  const audits = await durableSubmitQueueStore.listSubmitRemovalAudits();
  await durableSubmitQueueStore.deleteSubmitRemovalAudits(
    audits.map((audit) => audit.id),
  );
  setPersistedConsoleActionsForStory([]);
});

/**
 * Serves the project lists endpoint from the per-tab `list.json` responses that
 * each test already mocks, so tests keep describing the server's tab payloads.
 * The lists endpoint answers every request with the full state; delta behaviour
 * is covered by the server tests and by the unit tests of the sync modules.
 */
const CONSOLE_TEST_TAB_NAMES = [
  'todo-by-human',
  'workflow-blocker',
  'prs',
  'failed-preparation',
  'queued',
  'stories',
];

type TestJsonResponse = {
  ok: boolean;
  status: number;
  json: () => Promise<unknown>;
  text: () => Promise<string>;
};

const testJsonResponse = (body: unknown, status = 200): TestJsonResponse => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => body,
  text: async () => JSON.stringify(body),
});

const requestPathOf = (input: unknown): string => {
  const url =
    typeof input === 'string'
      ? input
      : input instanceof URL
        ? input.href
        : String((input as { url?: unknown }).url ?? input);
  return url.replace(/^https?:\/\/[^/]+/, '');
};

/** Each answer is a newer server revision, as the real endpoint issues one per change. */
let testListRevision = 0;

const fullListsFromTabResponses = async (
  pjcode: string,
  fetchTab: (path: string) => Promise<unknown>,
): Promise<TestJsonResponse> => {
  const tabs: Record<string, unknown> = {};
  let firstFailure: unknown = null;
  let succeeded = 0;
  for (const tab of CONSOLE_TEST_TAB_NAMES) {
    let response: TestJsonResponse | undefined;
    try {
      response = (await fetchTab(`/projects/${pjcode}/${tab}/list.json`)) as
        TestJsonResponse | undefined;
    } catch (cause: unknown) {
      firstFailure ??= cause;
      continue;
    }
    if (response === undefined || response === null) continue;
    if (response.status === 404) continue;
    if (!response.ok) return testJsonResponse({}, response.status);
    succeeded += 1;
    const payload = (await response.json()) as Record<string, unknown>;
    const { items, ...document } = payload;
    const rows: unknown[] = Array.isArray(items) ? items : [];
    tabs[tab] = {
      document,
      ...(Array.isArray(items)
        ? { order: rows.map((_row, index) => String(index)) }
        : {}),
      upserts: rows.map((row, index) => ({ id: String(index), row })),
    };
  }
  if (succeeded === 0 && firstFailure !== null) throw firstFailure;
  testListRevision += 1;
  return testJsonResponse({
    revision: testListRevision,
    mode: 'full',
    tabs,
    removedTabs: [],
  });
};

/** A test that serves the lists endpoint itself sets this flag to bypass the adapter. */
const RAW_FETCH_FLAG = '__consoleRawFetchForTest';
const rawFetchRequestedByTest = (): boolean =>
  (globalThis as Record<string, unknown>)[RAW_FETCH_FLAG] === true;

const installListsEndpointAdapter = (): void => {
  type FetchLike = (input: unknown, init?: unknown) => Promise<unknown>;
  let installed: FetchLike | undefined;
  let proxied: FetchLike | undefined;
  const adapt =
    (target: FetchLike) =>
    (args: unknown[]): Promise<unknown> => {
      const input = args[0];
      const implementation = (
        tabPath: unknown,
        init?: unknown,
      ): Promise<unknown> =>
        args.length > 1
          ? Reflect.apply(target, undefined, [tabPath, init])
          : Reflect.apply(target, undefined, [tabPath]);
      if (rawFetchRequestedByTest())
        return Reflect.apply(target, undefined, args);
      const path = requestPathOf(input);
      const lists = /^\/projects\/([^/?]+)\/lists(\?|$)/.exec(path);
      if (lists !== null) {
        return fullListsFromTabResponses(lists[1], (tabPath) =>
          implementation(tabPath),
        );
      }
      if (/^\/projects\/[^/?]+\/details(\?|$)/.test(path)) {
        return Promise.resolve(
          testJsonResponse({
            revision: 1,
            mode: 'full',
            details: [],
            removedDetails: [],
            nextOffset: null,
          }),
        );
      }
      return Reflect.apply(target, undefined, args);
    };
  Object.defineProperty(globalThis, 'fetch', {
    configurable: true,
    get: () => {
      if (installed === undefined) return undefined;
      if (proxied === undefined) {
        const target = installed;
        proxied = new Proxy(target, {
          apply: (_function, _thisArg, args: unknown[]) => adapt(target)(args),
          get: (_function, property) => Reflect.get(target, property),
        }) as FetchLike;
      }
      return proxied;
    },
    set: (value: FetchLike) => {
      installed = value;
      proxied = undefined;
    },
  });
};

installListsEndpointAdapter();
