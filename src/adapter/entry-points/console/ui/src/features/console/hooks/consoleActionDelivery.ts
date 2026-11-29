import { attachmentBlobStore } from '../lib/attachmentBlobStore';
import {
  ConsoleNetworkError,
  ConsoleOperationRejectedError,
} from '../lib/consoleApi';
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

export const CONSOLE_ACTION_DELIVERY_STORAGE_KEY =
  'console-action-delivery-queue';
const inFlightActionIds = new Set<string>();

export const loadPersistedConsoleActions = (): ConsoleOfflineQueuedAction[] => {
  try {
    const raw = localStorage.getItem(CONSOLE_ACTION_DELIVERY_STORAGE_KEY);
    if (raw !== null) {
      const parsed: unknown = JSON.parse(raw);
      return Array.isArray(parsed)
        ? (parsed as ConsoleOfflineQueuedAction[])
        : [];
    }
    return [];
  } catch {
    return [];
  }
};

export const savePersistedConsoleActions = (
  actions: ConsoleOfflineQueuedAction[],
): void => {
  localStorage.setItem(
    CONSOLE_ACTION_DELIVERY_STORAGE_KEY,
    JSON.stringify(actions),
  );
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
  const payload: unknown =
    typeof response.json === 'function'
      ? await response
          .json()
          .catch(async () =>
            typeof response.text === 'function' ? response.text() : {},
          )
      : typeof response.text === 'function'
        ? await response.text()
        : {};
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
      load: loadPersistedConsoleActions,
      save: savePersistedConsoleActions,
    },
    deliver: async (action) => {
      await deliverConsoleAction(action, submitKeepalive);
    },
    isNetworkFailure: (cause: unknown): boolean =>
      cause instanceof TypeError || cause instanceof ConsoleNetworkError,
    describeFailure: (cause: unknown): string =>
      cause instanceof Error ? cause.message : String(cause),
  });

export const flushPersistedConsoleActions = (
  options: PersistedSubmitFlushOptions = {},
): Promise<PersistentSubmitFlushOutcome> => {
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
  loadPersistedConsoleActions().some(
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
