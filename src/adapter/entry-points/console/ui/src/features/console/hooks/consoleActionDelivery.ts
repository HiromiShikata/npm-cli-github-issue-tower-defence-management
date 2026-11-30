import { attachmentBlobStore } from '../lib/attachmentBlobStore';
import {
  ConsoleNetworkError,
  ConsoleOperationRejectedError,
} from '../lib/consoleApi';
import {
  durableSubmitQueueStore,
  migrateLegacySubmitStorage,
} from '../lib/durableSubmitQueueStore';
import {
  createPersistentSubmitQueue,
  type PersistentSubmitFailureKind,
  type PersistentSubmitFlushOutcome,
} from '../logic/persistentSubmitQueue';
import type {
  ConsoleOfflinePayload,
  ConsoleOfflineQueuedAction,
} from './useConsoleActionQueue';
import { overlayCloseSuccessRecord } from './useConsoleOverlay';

const inFlightActionIds = new Set<string>();

let persistedActions: ConsoleOfflineQueuedAction[] = [];
const committedWriteByActionId = new Map<string, Promise<void>>();
const inFlightPersistedWrites = new Set<Promise<void>>();
let hydration: Promise<void> | null = null;
let queueVersion = 0;
const heldSubmitIds = new Set<string>();

export type PersistedSubmitFailureHandler = (
  action: ConsoleOfflineQueuedAction,
  cause: unknown,
) => void;

let persistedSubmitFailureHandler: PersistedSubmitFailureHandler | null = null;

export const setPersistedSubmitFailureHandler = (
  handler: PersistedSubmitFailureHandler | null,
): void => {
  persistedSubmitFailureHandler = handler;
};

const trackPersistedWrite = (
  action: ConsoleOfflineQueuedAction,
  write: Promise<void>,
): void => {
  queueVersion += 1;
  committedWriteByActionId.set(action.id, write);
  inFlightPersistedWrites.add(write);
  write.then(
    () => inFlightPersistedWrites.delete(write),
    () => inFlightPersistedWrites.delete(write),
  );
  write.catch((cause: unknown) => {
    console.error('Failed to save a submit in IndexedDB:', cause);
    persistedSubmitFailureHandler?.(action, cause);
    refreshPersistedConsoleActions().catch((refreshCause: unknown) => {
      console.error('Failed to re-read the saved submits:', refreshCause);
    });
  });
};

export const loadPersistedConsoleActions = (): ConsoleOfflineQueuedAction[] => [
  ...persistedActions,
];

export const savePersistedConsoleActions = (
  actions: ConsoleOfflineQueuedAction[],
): void => {
  queueVersion += 1;
  const nextIds = new Set(actions.map((action) => action.id));
  for (const previous of persistedActions) {
    if (!nextIds.has(previous.id)) {
      trackPersistedWrite(
        previous,
        durableSubmitQueueStore.removeAction(previous.id),
      );
    }
  }
  const previousById = new Map(
    persistedActions.map((action) => [action.id, action]),
  );
  for (const action of actions) {
    const previous = previousById.get(action.id);
    if (
      previous !== undefined &&
      JSON.stringify(previous) === JSON.stringify(action)
    ) {
      continue;
    }
    trackPersistedWrite(action, durableSubmitQueueStore.putAction(action));
  }
  persistedActions = [...actions];
};

export const whenPersistedWritesSettled = async (): Promise<void> => {
  await Promise.allSettled([...inFlightPersistedWrites]);
};

export const awaitPersistedConsoleAction = (id: string): Promise<void> =>
  committedWriteByActionId.get(id) ?? Promise.resolve();

const refreshPersistedConsoleActions = async (): Promise<void> => {
  for (;;) {
    await whenPersistedWritesSettled();
    const versionBeforeRead = queueVersion;
    const stored = await durableSubmitQueueStore.listActions();
    if (versionBeforeRead === queueVersion) {
      persistedActions = stored;
      return;
    }
  }
};

export const hydrateConsoleActionQueue = (): Promise<void> => {
  hydration ??= (async () => {
    let migrationFailure: { cause: unknown } | null = null;
    try {
      await migrateLegacySubmitStorage(
        durableSubmitQueueStore,
        window.localStorage,
      );
    } catch (cause: unknown) {
      migrationFailure = { cause };
    }
    const stored = await durableSubmitQueueStore.listActions();
    const storedIds = new Set(stored.map((action) => action.id));
    persistedActions = [
      ...stored,
      ...persistedActions.filter((action) => !storedIds.has(action.id)),
    ];
    if (migrationFailure !== null) {
      throw migrationFailure.cause;
    }
  })();
  return hydration;
};

export const whenConsoleActionQueueHydrated = (): Promise<void> =>
  hydration ?? Promise.resolve();

export const holdPersistedConsoleActions = (
  ids: ReadonlyArray<string>,
): void => {
  for (const id of ids) heldSubmitIds.add(id);
};

export const releasePersistedConsoleActions = (
  ids: ReadonlyArray<string>,
): void => {
  for (const id of ids) heldSubmitIds.delete(id);
};

export const sendableSubmitsInPressOrder = (): ConsoleOfflineQueuedAction[] => {
  const persisted = loadPersistedConsoleActions();
  const firstHeldIndex = persisted.findIndex((action) =>
    heldSubmitIds.has(action.id),
  );
  return firstHeldIndex === -1 ? persisted : persisted.slice(0, firstHeldIndex);
};

const releasedPersistedConsoleActions = (): ConsoleOfflineQueuedAction[] =>
  loadPersistedConsoleActions().filter(
    (action) => !heldSubmitIds.has(action.id),
  );

export const setPersistedConsoleActionsForStory = (
  actions: ConsoleOfflineQueuedAction[],
): void => {
  queueVersion += 1;
  persistedActions = [...actions];
  for (const action of actions) {
    trackPersistedWrite(action, durableSubmitQueueStore.putAction(action));
  }
};

const mergeSaveWithHeldSubmits = (
  next: ConsoleOfflineQueuedAction[],
): ConsoleOfflineQueuedAction[] => {
  const shownIds = new Set(
    sendableSubmitsInPressOrder().map((action) => action.id),
  );
  const nextById = new Map(next.map((action) => [action.id, action]));
  const merged: ConsoleOfflineQueuedAction[] = [];
  for (const current of loadPersistedConsoleActions()) {
    if (!shownIds.has(current.id)) {
      merged.push(current);
    } else if (nextById.has(current.id)) {
      merged.push(nextById.get(current.id) as ConsoleOfflineQueuedAction);
      nextById.delete(current.id);
    }
  }
  return [...merged, ...nextById.values()];
};

export const persistConsoleAction = (
  action: ConsoleOfflineQueuedAction,
): void => {
  const existing = loadPersistedConsoleActions();
  if (existing.some((entry) => entry.id === action.id)) {
    savePersistedConsoleActions(
      existing.map((entry) => (entry.id === action.id ? action : entry)),
    );
    return;
  }
  savePersistedConsoleActions([...existing, action]);
};

export const persistConsoleActionAndWait = (
  action: ConsoleOfflineQueuedAction,
): Promise<void> => {
  persistConsoleAction(action);
  return awaitPersistedConsoleAction(action.id);
};

export const markPersistedSubmitFailed = (id: string, reason: string): void => {
  savePersistedConsoleActions(
    loadPersistedConsoleActions().map((action) =>
      action.id === id ? { ...action, failedReason: reason } : action,
    ),
  );
};

export const updatePersistedRequestBody = (
  id: string,
  patch: Record<string, unknown>,
): void => {
  savePersistedConsoleActions(
    loadPersistedConsoleActions().map((action) =>
      action.id === id
        ? { ...action, requestBody: { ...action.requestBody, ...patch } }
        : action,
    ),
  );
};

export const removePersistedConsoleAction = (id: string): void => {
  savePersistedConsoleActions(
    loadPersistedConsoleActions().filter((action) => action.id !== id),
  );
  attachmentBlobStore.deleteAttachments(id).catch((cause: unknown) => {
    console.warn('Failed to delete the stored attachments of a submit:', cause);
  });
};

export const CREATE_TASK_WITH_ATTACHMENTS_PATH =
  '/console-create-task-with-attachments';

export type AttachmentTaskDeliverer = (
  action: ConsoleOfflineQueuedAction,
) => Promise<void>;

let attachmentTaskDeliverer: AttachmentTaskDeliverer | null = null;

export const setAttachmentTaskDeliverer = (
  deliverer: AttachmentTaskDeliverer | null,
): void => {
  attachmentTaskDeliverer = deliverer;
};

const deliverAttachmentTask = async (
  action: ConsoleOfflineQueuedAction,
): Promise<void> => {
  if (attachmentTaskDeliverer === null) {
    throw new Error('Creating a task with attachments is not available here.');
  }
  await attachmentTaskDeliverer(action);
  await attachmentBlobStore.deleteAttachments(action.id);
};

export const SUBMIT_REQUEST_TIMEOUT_MS = 15_000;
const GATEWAY_UNAVAILABLE_STATUSES: ReadonlyArray<number> = [502, 503, 504];

const readResponsePayload = async (response: Response): Promise<unknown> => {
  if (typeof response.text === 'function') {
    const raw = await response.text();
    try {
      return JSON.parse(raw) as unknown;
    } catch {
      return raw;
    }
  }
  if (typeof response.json === 'function') {
    return response.json().catch(() => ({}));
  }
  return {};
};

const deliverConsoleActionRequest = async (
  action: ConsoleOfflineQueuedAction,
  keepalive: boolean,
  signal: AbortSignal,
): Promise<unknown> => {
  const response = await fetch(action.apiPath, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...action.requestBody, actionId: action.id }),
    signal,
    ...(keepalive ? { keepalive: true } : {}),
  });
  if (GATEWAY_UNAVAILABLE_STATUSES.includes(response.status)) {
    throw new ConsoleNetworkError(
      `Console server unavailable: HTTP ${response.status}`,
    );
  }
  const payload: unknown = await readResponsePayload(response);
  if (!response.ok) {
    const reason =
      typeof payload === 'object' && payload !== null && 'error' in payload
        ? String((payload as { error: unknown }).error)
        : typeof payload === 'string' && payload.length > 0
          ? payload
          : `HTTP ${response.status}`;
    throw new ConsoleOperationRejectedError(
      reason,
      typeof payload === 'object' &&
        payload !== null &&
        typeof (payload as { commentPosted?: unknown }).commentPosted ===
          'boolean'
        ? (payload as { commentPosted: boolean }).commentPosted
        : null,
    );
  }
  if (
    typeof payload === 'object' &&
    payload !== null &&
    'ok' in payload &&
    (payload as { ok: unknown }).ok === false
  ) {
    throw new ConsoleOperationRejectedError(
      'error' in payload
        ? String((payload as { error: unknown }).error)
        : 'Action failed',
      (payload as { commentPosted?: unknown }).commentPosted === false
        ? false
        : null,
    );
  }
  return payload;
};

export const deliverConsoleAction = async (
  action: ConsoleOfflineQueuedAction,
  keepalive = false,
): Promise<unknown> => {
  if (action.apiPath === CREATE_TASK_WITH_ATTACHMENTS_PATH) {
    await deliverAttachmentTask(action);
    return undefined;
  }
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort();
  }, SUBMIT_REQUEST_TIMEOUT_MS);
  let payload: unknown;
  try {
    payload = await deliverConsoleActionRequest(
      action,
      keepalive,
      controller.signal,
    );
  } catch (cause: unknown) {
    if (controller.signal.aborted) {
      throw new ConsoleNetworkError(
        `Submit request timed out after ${SUBMIT_REQUEST_TIMEOUT_MS} ms`,
      );
    }
    throw cause;
  } finally {
    clearTimeout(timer);
  }
  overlayCloseSuccessRecord(action.requestBody, payload);
  return payload;
};

export const deliverPersistedConsoleAction = async (
  action: ConsoleOfflineQueuedAction,
  keepalive = false,
): Promise<unknown> => {
  if (inFlightActionIds.has(action.id)) return undefined;
  inFlightActionIds.add(action.id);
  try {
    await awaitPersistedConsoleAction(action.id);
    const result = await deliverConsoleAction(action, keepalive);
    removePersistedConsoleAction(action.id);
    return result;
  } catch (error) {
    inFlightActionIds.delete(action.id);
    throw error;
  }
};

export type PersistedSubmitFlushOptions = {
  keepalive?: boolean;
  onDelivered?: (action: ConsoleOfflineQueuedAction) => void;
  onFailed?: (
    action: ConsoleOfflineQueuedAction,
    cause: unknown,
    kind: PersistentSubmitFailureKind,
  ) => void;
};

let submitKeepalive = false;

const persistedSubmitQueue =
  createPersistentSubmitQueue<ConsoleOfflineQueuedAction>({
    store: {
      load: sendableSubmitsInPressOrder,
      save: (actions) =>
        savePersistedConsoleActions(mergeSaveWithHeldSubmits(actions)),
    },
    deliver: async (action) => {
      await awaitPersistedConsoleAction(action.id);
      await deliverConsoleAction(action, submitKeepalive);
    },
    isNetworkFailure: (cause: unknown): boolean =>
      cause instanceof TypeError || cause instanceof ConsoleNetworkError,
    describeFailure: (cause: unknown): string =>
      cause instanceof Error ? cause.message : String(cause),
  });

export const flushPersistedConsoleActions = async (
  options: PersistedSubmitFlushOptions = {},
): Promise<PersistentSubmitFlushOutcome> => {
  await refreshPersistedConsoleActions();
  submitKeepalive = options.keepalive ?? false;
  return persistedSubmitQueue.flush({
    onDelivered: options.onDelivered,
    onFailed: options.onFailed,
  });
};

export const deliverPersistedConsoleActions = async (): Promise<void> => {
  await flushPersistedConsoleActions();
};

export const hasPendingPersistedConsoleActions = (): boolean =>
  releasedPersistedConsoleActions().some(
    (action) => action.failedReason === undefined,
  );

export const hasPendingPersistedConsoleActionsAhead = (
  ids: ReadonlyArray<string>,
): boolean => {
  const persisted = loadPersistedConsoleActions();
  const ownIndex = persisted.findIndex((action) => ids.includes(action.id));
  const ahead = ownIndex === -1 ? persisted : persisted.slice(0, ownIndex);
  return ahead.some((action) => action.failedReason === undefined);
};

export const retryFailedPersistedConsoleAction = (id: string): void => {
  savePersistedConsoleActions(
    loadPersistedConsoleActions().map((action) =>
      action.id === id ? { ...action, failedReason: undefined } : action,
    ),
  );
};

export const payloadWithActionId = (
  payload: ConsoleOfflinePayload,
  actionId: string,
): ConsoleOfflinePayload => ({
  ...payload,
  requestBody: { ...payload.requestBody, actionId },
});
