import {
  AttachmentFilesMissingError,
  attachmentBlobStore,
} from '../lib/attachmentBlobStore';
import {
  type ClientDiagnosticFields,
  type ClientDiagnosticSource,
  recordClientDiagnostic,
} from '../lib/clientDiagnostics';
import {
  announceServerReachable,
  CONSOLE_ACTION_ACCEPTS_IN_PROGRESS_PATHS,
  ConsoleAttachmentPermanentFailureError,
  ConsoleNetworkError,
  ConsoleOperationRejectedError,
  CREATE_ISSUE_OPERATION_PATH,
  clearConsoleActionAcceptance,
  notifyElapsedCommentFailure,
  setConsoleActionRequestLifecycle,
  subscribeConsoleActionAccepted,
} from '../lib/consoleApi';
import { sharedConsoleRequestPriorityGate } from '../lib/consoleRequestPriorityGate';
import {
  durableAcceptedConsoleActionStore,
  durableSubmitQueueStore,
  migrateLegacySubmitStorage,
} from '../lib/durableSubmitQueueStore';
import { loadHeldAttachmentRetryTime } from '../lib/heldAttachmentRetryStorage';
import { assertNoUnfinishedUploadPlaceholderInRequest } from '../lib/pendingUploads';
import {
  createSubmitRemovalAuditRecord,
  flushSubmitRemovalAudits,
} from '../lib/submitRemovalAudit';
import { publishConsoleCreatedTaskUrl } from '../logic/consoleCreatedTaskUrl';
import { isDefinitiveRefusalStatus } from '../logic/failedSubmitAutoRetry';
import { isBlockedByHeldUploadWait } from '../logic/heldUploadWait';
import {
  createPersistentSubmitQueue,
  deliveryKeyOf,
  type PersistentSubmitFailureKind,
  type PersistentSubmitFlushOutcome,
} from '../logic/persistentSubmitQueue';
import {
  discardHeldAttachments,
  HeldUploadWaitingError,
  heldAttachmentIdsInRequestBody,
  requestBodyHasHeldAttachments,
  uploadConsoleAttachmentFile,
  uploadHeldAttachmentsInRequestBody,
} from './heldAttachments';
import type {
  ConsoleOfflinePayload,
  ConsoleOfflineQueuedAction,
} from './useConsoleActionQueue';
import { probeConsoleOnline } from './useConsoleConnectivity';
import {
  overlayActionDeliveredRecord,
  overlayCloseSuccessRecord,
} from './useConsoleOverlay';

export { CREATE_ISSUE_OPERATION_PATH } from '../lib/consoleApi';

const inFlightActionIds = new Set<string>();
const inFlightDeliveries = new Map<string, Promise<unknown>>();
const deliveryControllers = new Map<string, AbortController>();
const persistSourceByActionId = new Map<string, ClientDiagnosticSource>();
const LEGACY_DELIVERY_STORAGE_KEY = 'console-action-delivery-queue';
const LEGACY_OFFLINE_STORAGE_KEY = 'console-offline-action-queue';

const errorFieldsOf = (cause: unknown): ClientDiagnosticFields => {
  if (cause instanceof SyntaxError) return { errorName: cause.name };
  return {
    errorName: cause instanceof Error ? cause.name : typeof cause,
    errorMessage: cause instanceof Error ? cause.message : String(cause),
  };
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

export const actionDiagnosticFields = (
  action: ConsoleOfflineQueuedAction,
): ClientDiagnosticFields => ({
  actionId: action.id,
  apiPath: action.apiPath,
  requestBody: action.requestBody,
  projectItemId: action.projectItemId,
  issueNumber: action.itemNumber,
});

export const payloadDiagnosticFields = (
  payload: ConsoleOfflinePayload,
): ClientDiagnosticFields => ({
  actionId: payload.id,
  apiPath: payload.apiPath,
  requestBody: payload.requestBody,
  projectItemId: payload.projectItemId,
  issueNumber: payload.itemNumber,
});

export const queueCountFields = (
  entries: ConsoleOfflineQueuedAction[],
): Pick<ClientDiagnosticFields, 'pendingCount' | 'failedCount'> => {
  const failedCount = entries.filter(
    (entry) => entry.failedReason !== undefined,
  ).length;
  return { pendingCount: entries.length - failedCount, failedCount };
};

type LegacyEntry = { key: string; id: string };

const readLegacyEntries = (): LegacyEntry[] => {
  const entries: LegacyEntry[] = [];
  for (const key of [LEGACY_DELIVERY_STORAGE_KEY, LEGACY_OFFLINE_STORAGE_KEY]) {
    try {
      const raw = window.localStorage.getItem(key);
      if (raw === null) continue;
      const parsed: unknown = JSON.parse(raw);
      if (!Array.isArray(parsed)) continue;
      for (const item of parsed as Array<{ id?: unknown }>) {
        entries.push({ key, id: String(item.id) });
      }
    } catch (cause: unknown) {
      recordClientDiagnostic({
        type: 'queue_load_failed',
        reason: 'legacy_count',
        ...errorFieldsOf(cause),
      });
    }
  }
  return entries;
};

let persistedActions: ConsoleOfflineQueuedAction[] = [];
const committedWriteByActionId = new Map<string, Promise<void>>();
const inFlightPersistedWrites = new Set<Promise<void>>();
let hydration: Promise<void> | null = null;
let queueVersion = 0;
const heldSubmitIds = new Set<string>();
const persistedSubmitFailureListeners = new Set<
  (action: ConsoleOfflineQueuedAction, cause: unknown) => void
>();

export const subscribeConsolePersistedSubmitFailure = (
  listener: (action: ConsoleOfflineQueuedAction, cause: unknown) => void,
): (() => void) => {
  persistedSubmitFailureListeners.add(listener);
  return () => persistedSubmitFailureListeners.delete(listener);
};

export const notifyConsolePersistedSubmitFailure = (
  action: ConsoleOfflineQueuedAction,
  cause: unknown,
): void => {
  for (const listener of persistedSubmitFailureListeners)
    listener(action, cause);
};

const acceptedActions = new Map<string, ConsoleOfflineQueuedAction>();
const consoleActionQueueChangedListeners = new Set<() => void>();

export const subscribeConsoleActionQueueChanged = (
  listener: () => void,
): (() => void) => {
  consoleActionQueueChangedListeners.add(listener);
  for (const action of acceptedActions.values())
    startAcceptedActionPolling(action);
  return () => {
    consoleActionQueueChangedListeners.delete(listener);
    if (consoleActionQueueChangedListeners.size === 0) {
      for (const controller of acceptedActionPolls.values()) controller.abort();
      acceptedActionPolls.clear();
    }
  };
};

const notifyConsoleActionQueueChanged = (): void => {
  for (const listener of consoleActionQueueChangedListeners) listener();
};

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

const persistedWriteComplete = (id: string, write: Promise<void>): void => {
  inFlightPersistedWrites.delete(write);
  if (committedWriteByActionId.get(id) === write)
    committedWriteByActionId.delete(id);
};

const trackPersistedWrite = (
  action: ConsoleOfflineQueuedAction,
  write: Promise<void>,
  kind: 'put' | 'remove' = 'put',
): void => {
  queueVersion += 1;
  committedWriteByActionId.set(action.id, write);
  inFlightPersistedWrites.add(write);
  const source = persistSourceByActionId.get(action.id) ?? 'unspecified';
  write.then(
    () => {
      persistedWriteComplete(action.id, write);
      if (kind === 'put') {
        recordClientDiagnostic({
          type: 'submit_persisted',
          source,
          ...actionDiagnosticFields(action),
          ...queueCountFields(loadPersistedConsoleActions()),
        });
      }
    },
    () => inFlightPersistedWrites.delete(write),
  );
  write.catch((cause: unknown) => {
    console.error('Failed to save a submit in IndexedDB:', cause);
    durableSubmitQueueStore.listActions().then(
      (stored) =>
        recordClientDiagnostic({
          type: 'persist_threw',
          source,
          ...actionDiagnosticFields(action),
          ...errorFieldsOf(cause),
          ...queueCountFields(stored),
        }),
      () =>
        recordClientDiagnostic({
          type: 'persist_threw',
          source,
          ...actionDiagnosticFields(action),
          ...errorFieldsOf(cause),
          reason: 'stored_count_unavailable',
        }),
    );
    if (kind === 'put') persistedSubmitFailureHandler?.(action, cause);
    refreshPersistedConsoleActions().catch((refreshCause: unknown) => {
      console.error('Failed to re-read the saved submits:', refreshCause);
    });
  });
};

const trackPersistedRemoval = (id: string, write: Promise<void>): void => {
  queueVersion += 1;
  committedWriteByActionId.set(id, write);
  inFlightPersistedWrites.add(write);
  write.then(
    () => persistedWriteComplete(id, write),
    () => inFlightPersistedWrites.delete(write),
  );
  write.catch((cause: unknown) => {
    console.error('Failed to remove a submit from IndexedDB:', cause);
    refreshPersistedConsoleActions().catch((refreshCause: unknown) => {
      console.error('Failed to re-read the saved submits:', refreshCause);
    });
  });
};

export const loadPersistedConsoleActions = (): ConsoleOfflineQueuedAction[] => [
  ...persistedActions,
];

export const loadUnsettledConsoleActions = (): ConsoleOfflineQueuedAction[] => [
  ...persistedActions.filter((action) => action.definitiveRefusal !== true),
  ...[...acceptedActions.values()].filter(
    (action) =>
      action.definitiveRefusal !== true && action.failedReason === undefined,
  ),
];

export const savePersistedConsoleActions = (
  actions: ConsoleOfflineQueuedAction[],
): void => {
  queueVersion += 1;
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
    const previousWrite = committedWriteByActionId.get(action.id);
    const putAction = (): Promise<void> =>
      durableSubmitQueueStore.putAction(action);
    trackPersistedWrite(
      action,
      previousWrite === undefined
        ? putAction()
        : previousWrite.then(putAction, putAction),
    );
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
      persistedActions = stored.filter(
        (action) => !acceptedActions.has(action.id),
      );
      return;
    }
  }
};

const requestStoragePersistence = async (): Promise<boolean | null> => {
  if (
    typeof navigator === 'undefined' ||
    navigator.storage?.persist === undefined
  )
    return null;
  try {
    return await navigator.storage.persist();
  } catch {
    return null;
  }
};

export const hydrateConsoleActionQueue = (): Promise<void> => {
  hydration ??= (async () => {
    const legacyEntries = readLegacyEntries();
    const legacyCount = legacyEntries.length;
    let migrationFailure: { cause: unknown } | null = null;
    let knownBeforeIds = new Set<string>();
    let knownBeforeIdsUnavailable = false;
    try {
      knownBeforeIds = new Set(
        (await durableSubmitQueueStore.listActions()).map(
          (action) => action.id,
        ),
      );
    } catch (cause: unknown) {
      knownBeforeIdsUnavailable = true;
      recordClientDiagnostic({
        type: 'queue_load_failed',
        reason: 'legacy_known_ids',
        ...errorFieldsOf(cause),
      });
    }
    try {
      await migrateLegacySubmitStorage(
        durableSubmitQueueStore,
        window.localStorage,
      );
    } catch (cause: unknown) {
      migrationFailure = { cause };
      recordClientDiagnostic({
        type: 'queue_load_failed',
        reason: 'legacy_migration',
        ...errorFieldsOf(cause),
      });
    }
    for (const entry of legacyEntries) {
      if (window.localStorage.getItem(entry.key) !== null) continue;
      const alreadyKnown = knownBeforeIds.has(entry.id);
      knownBeforeIds.add(entry.id);
      recordClientDiagnostic({
        type: 'submit_removed',
        reason: knownBeforeIdsUnavailable
          ? 'legacy_unclassified'
          : alreadyKnown
            ? 'legacy_dropped'
            : 'legacy_migrated',
        actionId: entry.id,
        presentInQueue: true,
      });
    }
    let stored: ConsoleOfflineQueuedAction[];
    try {
      stored = await durableSubmitQueueStore.listActions();
    } catch (cause: unknown) {
      recordClientDiagnostic({
        type: 'queue_load_failed',
        reason: 'stored_list',
        ...errorFieldsOf(cause),
      });
      throw cause;
    }
    const storedIds = new Set(stored.map((action) => action.id));
    for (const action of await durableAcceptedConsoleActionStore.listActions()) {
      acceptedActions.set(action.id, action);
    }
    persistedActions = [
      ...stored.filter((action) => !acceptedActions.has(action.id)),
      ...persistedActions.filter((action) => !storedIds.has(action.id)),
    ];
    recordClientDiagnostic({
      type: 'mount_snapshot',
      legacyCount,
      origin: location.origin,
      storageCreated: durableSubmitQueueStore.databaseWasCreated?.() ?? false,
      storagePersisted: await requestStoragePersistence(),
      actionIds: persistedActions.map((action) => action.id),
      ...queueCountFields(persistedActions),
    });
    for (const action of acceptedActions.values())
      startAcceptedActionPolling(action);
    notifyConsoleActionQueueChanged();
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
  const heldKeys = new Set<string>();
  return loadPersistedConsoleActions().filter((action) => {
    const key = deliveryKeyOf(action);
    if (heldSubmitIds.has(action.id)) {
      heldKeys.add(key);
      return false;
    }
    return !acceptedActions.has(action.id) && !heldKeys.has(key);
  });
};

const releasedPersistedConsoleActions = (): ConsoleOfflineQueuedAction[] =>
  loadPersistedConsoleActions().filter(
    (action) =>
      !heldSubmitIds.has(action.id) && !acceptedActions.has(action.id),
  );

export const setPersistedConsoleActionsForStory = (
  actions: ConsoleOfflineQueuedAction[],
): void => {
  const keptIds = new Set(actions.map((action) => action.id));
  for (const id of heldSubmitIds) {
    if (!keptIds.has(id)) heldSubmitIds.delete(id);
  }
  for (const [id, controller] of deliveryControllers) {
    if (!keptIds.has(id)) controller.abort();
  }
  for (const id of acceptedActions.keys()) {
    if (!keptIds.has(id)) removePersistedConsoleAction(id, 'discarded');
  }
  savePersistedConsoleActions(actions);
};

export const replacePersistedConsoleActionsForStory = async (
  actions: ConsoleOfflineQueuedAction[],
): Promise<void> => {
  setPersistedConsoleActionsForStory(actions);
  await whenConsoleActionQueueHydrated().catch(() => undefined);
  await whenPersistedWritesSettled();
  const keptIds = new Set(actions.map((action) => action.id));
  const stale = (await durableSubmitQueueStore.listActions()).filter(
    (action) => !keptIds.has(action.id),
  );
  if (stale.length === 0) return;
  await Promise.all(
    stale.map((action) =>
      removeSubmitRowWithAudit(action.id, 'storybook_replaced'),
    ),
  );
  await refreshPersistedConsoleActions();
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
      const nextEntry = nextById.get(current.id);
      merged.push(nextEntry ?? current);
      nextById.delete(current.id);
    } else if (nextById.has(current.id)) {
      merged.push(nextById.get(current.id) as ConsoleOfflineQueuedAction);
      nextById.delete(current.id);
    }
  }
  return [...merged, ...nextById.values()];
};

export const persistConsoleAction = (
  action: ConsoleOfflineQueuedAction,
  source: ClientDiagnosticSource = 'unspecified',
): void => {
  persistSourceByActionId.set(action.id, source);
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
  source: ClientDiagnosticSource = 'unspecified',
): Promise<void> => {
  persistConsoleAction(action, source);
  return awaitPersistedConsoleAction(action.id);
};

const unansweredSendKey = (id: string): string =>
  `console-action-unanswered-sends:${id}`;

const unansweredSendCountOf = (action: ConsoleOfflineQueuedAction): number => {
  const storedCount =
    action.unansweredSendCount ?? (action.sentOnce === true ? 1 : 0);
  try {
    const count = Number(
      globalThis.localStorage.getItem(unansweredSendKey(action.id)),
    );
    return Number.isSafeInteger(count) && count > 0 ? count : storedCount;
  } catch {
    return storedCount;
  }
};

export const hasUnansweredConsoleActionSend = (
  action: ConsoleOfflineQueuedAction,
): boolean => unansweredSendCountOf(action) > 0;

const updateUnansweredSendCount = (
  action: ConsoleOfflineQueuedAction,
  count: number,
): Promise<void> | undefined => {
  try {
    if (count > 0) {
      globalThis.localStorage.setItem(
        unansweredSendKey(action.id),
        String(count),
      );
      return undefined;
    }
    globalThis.localStorage.removeItem(unansweredSendKey(action.id));
  } catch {
    if (count > 0) {
      return persistConsoleActionAndWait(
        { ...action, unansweredSendCount: count },
        persistSourceByActionId.get(action.id),
      );
    }
  }
  if (
    action.sentOnce !== undefined ||
    action.unansweredSendCount !== undefined
  ) {
    return persistConsoleActionAndWait(
      { ...action, sentOnce: undefined, unansweredSendCount: undefined },
      persistSourceByActionId.get(action.id),
    );
  }
  return undefined;
};

const recordConsoleActionSend = (id: string): Promise<void> | undefined => {
  const action = persistedActions.find((entry) => entry.id === id);
  if (
    action === undefined ||
    (!CONSOLE_ACTION_ACCEPTS_IN_PROGRESS_PATHS.has(action.apiPath) &&
      action.apiPath !== '/api/issuebody')
  )
    return undefined;
  return updateUnansweredSendCount(action, unansweredSendCountOf(action) + 1);
};

export const preparePersistedConsoleActionSend = (
  id: string,
): Promise<void> | undefined => {
  const action = persistedActions.find((entry) => entry.id === id);
  return action === undefined ||
    action.sentOnce === false ||
    hasUnansweredConsoleActionSend(action)
    ? undefined
    : recordConsoleActionSend(id);
};

export const clearUnansweredConsoleActionSend = (id: string): void => {
  const action = persistedActions.find((entry) => entry.id === id);
  if (action !== undefined)
    void updateUnansweredSendCount(action, 0)?.catch(() => undefined);
};

const predecessorIdOf = (
  action: ConsoleOfflineQueuedAction,
): string | undefined =>
  action.predecessorActionId ??
  (typeof action.requestBody.afterActionId === 'string'
    ? action.requestBody.afterActionId
    : undefined);

setConsoleActionRequestLifecycle((id) => {
  const action = persistedActions.find((entry) => entry.id === id);
  const predecessor =
    action === undefined ? undefined : predecessorIdOf(action);
  const afterActionId =
    predecessor !== undefined && acceptedActions.has(predecessor)
      ? predecessor
      : undefined;
  const marked = heldSubmitIds.has(id)
    ? preparePersistedConsoleActionSend(id)
    : undefined;
  return marked === undefined
    ? afterActionId
    : marked.then(() => afterActionId);
}, clearUnansweredConsoleActionSend);

export const markPersistedSubmitFailed = (id: string, reason: string): void => {
  const accepted = acceptedActions.get(id);
  const existing = loadPersistedConsoleActions();
  if (accepted !== undefined && !existing.some((action) => action.id === id))
    existing.push(accepted);
  const failed = existing.find((action) => action.id === id);
  const next = existing.map((action) =>
    action.id === id ? { ...action, failedReason: reason } : action,
  );
  if (accepted === undefined) {
    savePersistedConsoleActions(next);
  } else {
    const acceptanceWrite = awaitPersistedConsoleAction(id);
    persistedActions = next;
    const failedAction = { ...accepted, failedReason: reason };
    trackPersistedWrite(
      failedAction,
      acceptanceWrite.then(() =>
        durableSubmitQueueStore.putAction(failedAction),
      ),
    );
    acceptedActions.delete(id);
    clearConsoleActionAcceptance(id);
    acceptedActionPolls.get(id)?.abort();
    acceptedActionPolls.delete(id);
    const failedWrite = awaitPersistedConsoleAction(id);
    trackPersistedRemoval(
      id,
      failedWrite.then(() =>
        durableAcceptedConsoleActionStore.removeAction(
          id,
          createSubmitRemovalAuditRecord(id, 'write_failed'),
        ),
      ),
    );
  }
  recordClientDiagnostic({
    type: 'submit_marked_failed',
    reason,
    ...(failed === undefined
      ? { actionId: id }
      : actionDiagnosticFields(failed)),
    ...queueCountFields(next),
  });
};

export const markPersistedSubmitRateLimited = (
  id: string,
  retryNotBeforeEpochMs: number,
): void => {
  savePersistedConsoleActions(
    loadPersistedConsoleActions().map((action) =>
      action.id === id
        ? { ...action, rateLimited: true, retryNotBeforeEpochMs }
        : action,
    ),
  );
};

export const diagnoseSubmitHeldOffline = (
  fields: ClientDiagnosticFields,
): void => {
  recordClientDiagnostic({
    type: 'submit_held_offline',
    ...fields,
    ...queueCountFields(loadPersistedConsoleActions()),
  });
};

export const diagnoseOfflinePayloadsHeld = (
  payloads: ConsoleOfflinePayload[],
): void => {
  for (const payload of payloads) {
    diagnoseSubmitHeldOffline(payloadDiagnosticFields(payload));
  }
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

export type PersistedSubmitRemovalReason =
  'delivered' | 'undone' | 'discarded' | 'handed_back' | 'unspecified';

const removeSubmitRowWithAudit = (
  id: string,
  reason: PersistedSubmitRemovalReason | 'storybook_replaced',
): Promise<void> => {
  const audit = createSubmitRemovalAuditRecord(id, reason);
  const removal = durableSubmitQueueStore.removeAction(id, audit);
  removal.then(
    () => void flushSubmitRemovalAudits(),
    () => undefined,
  );
  return removal;
};

export const removePersistedConsoleAction = (
  id: string,
  reason: PersistedSubmitRemovalReason = 'unspecified',
): void => {
  heldSubmitIds.delete(id);
  clearUnansweredConsoleActionSend(id);
  if (reason !== 'delivered') deliveryControllers.get(id)?.abort();
  const accepted = acceptedActions.get(id);
  if (acceptedActions.delete(id)) {
    clearConsoleActionAcceptance(id);
    acceptedActionPolls.get(id)?.abort();
    acceptedActionPolls.delete(id);
    const previousWrite = awaitPersistedConsoleAction(id);
    trackPersistedRemoval(
      id,
      previousWrite.then(() =>
        durableAcceptedConsoleActionStore.removeAction(
          id,
          createSubmitRemovalAuditRecord(id, reason),
        ),
      ),
    );
  }
  const existing = loadPersistedConsoleActions();
  const removed = existing.find((action) => action.id === id);
  const next = existing.filter((action) => action.id !== id);
  savePersistedConsoleActions(next);
  const previousWrite = committedWriteByActionId.get(id);
  const removeAction = (): Promise<void> =>
    removeSubmitRowWithAudit(id, reason);
  const removal =
    previousWrite === undefined
      ? removeAction()
      : previousWrite.then(removeAction, removeAction);
  if (removed === undefined) trackPersistedRemoval(id, removal);
  else trackPersistedWrite(removed, removal, 'remove');
  recordClientDiagnostic({
    type: 'submit_removed',
    reason,
    actionId: id,
    presentInQueue: removed !== undefined,
    ...(removed === undefined ? {} : actionDiagnosticFields(removed)),
    ...queueCountFields(next),
  });
  attachmentBlobStore.deleteAttachments(id).catch((cause: unknown) => {
    console.warn('Failed to delete the stored attachments of a submit:', cause);
  });
  if (removed !== undefined && reason === 'discarded') {
    void discardHeldAttachments(
      heldAttachmentIdsInRequestBody(removed.requestBody),
      attachmentBlobStore,
    );
  }
  if (reason === 'delivered') {
    const delivered = removed ?? accepted;
    if (delivered !== undefined)
      overlayActionDeliveredRecord(delivered.requestBody);
  }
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

export const CREATE_TASK_STATUS_PATH = '/api/createtaskstatus';
export const CONSOLE_ACTION_STATUS_PATH = '/api/actionstatus';

const askServerWhetherTaskCreated = async (
  action: ConsoleOfflineQueuedAction,
): Promise<boolean> => {
  let response: Response;
  let requestStartedAt: number;
  try {
    requestStartedAt = performance.now();
    response = await fetch(CREATE_TASK_STATUS_PATH, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        nameWithOwner: action.requestBody.nameWithOwner,
        title: action.requestBody.title,
        actionId: action.id,
        enqueuedAgeMs: Date.now() - action.enqueuedAt,
      }),
    });
  } catch (cause: unknown) {
    throw new ConsoleNetworkError(
      cause instanceof Error ? cause.message : String(cause),
    );
  }
  announceServerReachable(requestStartedAt);
  const payload = await readResponsePayload(response);
  if (response.ok && typeof payload === 'object' && payload !== null) {
    if ('ok' in payload && (payload as { ok: unknown }).ok === false) {
      return false;
    }
    if (
      'ok' in payload &&
      (payload as { ok: unknown }).ok === true &&
      typeof (payload as { url?: unknown }).url === 'string'
    ) {
      publishConsoleCreatedTaskUrl(
        (payload as { ok: unknown; url: string }).url,
      );
      return true;
    }
  }
  throw new ConsoleNetworkError(
    `The console could not confirm the task creation (HTTP ${response.status}).`,
  );
};

const deliverAttachmentTask = async (
  action: ConsoleOfflineQueuedAction,
): Promise<void> => {
  if (attachmentTaskDeliverer === null) {
    throw new Error('Creating a task with attachments is not available here.');
  }
  try {
    await attachmentTaskDeliverer(action);
  } catch (cause: unknown) {
    if (!(cause instanceof AttachmentFilesMissingError)) throw cause;
    const created = await askServerWhetherTaskCreated(action);
    if (!created) throw cause;
  }
  await attachmentBlobStore.deleteAttachments(action.id);
};

export const SUBMIT_REQUEST_TIMEOUT_MS = 15_000;

export class ConsoleSubmitTimeoutError extends ConsoleNetworkError {
  constructor() {
    super(`Submit request timed out after ${SUBMIT_REQUEST_TIMEOUT_MS} ms`);
    this.name = 'ConsoleSubmitTimeoutError';
  }
}

export const SUBMIT_TIMEOUTS_BEFORE_RETRYABLE_FAILURE = 3;

export class ConsoleSubmitUnansweredError extends Error {
  constructor() {
    super(`Submit request timed out after ${SUBMIT_REQUEST_TIMEOUT_MS} ms`);
    this.name = 'ConsoleSubmitUnansweredError';
  }
}

class ConsoleActionStatusTransportError extends ConsoleNetworkError {}

class ConsoleActionStatusResponseError extends ConsoleNetworkError {}

export const SUBMIT_STATUS_POLL_INTERVAL_MS = 2_000;
export const SUBMIT_IN_PROGRESS_MAX_WAIT_MS = 300_000;

export class ConsoleSubmitStillInProgressError extends ConsoleNetworkError {
  constructor() {
    super(
      `Submit is still in progress on the server after ${SUBMIT_IN_PROGRESS_MAX_WAIT_MS} ms`,
    );
    this.name = 'ConsoleSubmitStillInProgressError';
  }
}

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

type ConsoleActionStateResponse = {
  state: 'in_progress' | 'completed' | 'failed' | 'unknown';
  result?: unknown;
  error?: string;
  statusCode?: number;
};

const askServerActionState = async (
  actionId: string,
  signal?: AbortSignal,
): Promise<ConsoleActionStateResponse> => {
  const controller = new AbortController();
  if (signal === undefined) deliveryControllers.set(actionId, controller);
  const timer = setTimeout(() => controller.abort(), SUBMIT_REQUEST_TIMEOUT_MS);
  const abort = (): void => controller.abort();
  signal?.addEventListener('abort', abort, { once: true });
  let response: Response;
  let payload: unknown;
  try {
    const cancelled = new Promise<never>((_resolve, reject) => {
      const rejectStatus = (): void =>
        reject(new ConsoleNetworkError('Submit status request was cancelled.'));
      if (signal?.aborted) rejectStatus();
      else
        controller.signal.addEventListener('abort', rejectStatus, {
          once: true,
        });
    });
    const readStatus = async () => {
      const requestStartedAt = performance.now();
      const reply = await fetch(CONSOLE_ACTION_STATUS_PATH, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ actionId }),
        signal: controller.signal,
      });
      announceServerReachable(requestStartedAt);
      return { response: reply, payload: await readResponsePayload(reply) };
    };
    if (signal?.aborted) abort();
    ({ response, payload } = await Promise.race([cancelled, readStatus()]));
  } catch (cause: unknown) {
    const message = cause instanceof Error ? cause.message : String(cause);
    throw cause instanceof TypeError
      ? new ConsoleActionStatusTransportError(message)
      : new ConsoleNetworkError(message);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
    if (deliveryControllers.get(actionId) === controller)
      deliveryControllers.delete(actionId);
  }
  if (
    !response.ok ||
    typeof payload !== 'object' ||
    payload === null ||
    (payload as { ok?: unknown }).ok !== true ||
    !['in_progress', 'completed', 'failed', 'unknown'].includes(
      (payload as { state?: unknown }).state as string,
    )
  ) {
    throw new ConsoleActionStatusResponseError(
      `The console could not confirm the submit status (HTTP ${response.status}).`,
    );
  }
  return payload as ConsoleActionStateResponse;
};

const isAcceptedActionResponse = (
  payload: unknown,
): payload is { state: 'in_progress'; actionId: string } =>
  typeof payload === 'object' &&
  payload !== null &&
  (payload as { state?: unknown }).state === 'in_progress' &&
  typeof (payload as { actionId?: unknown }).actionId === 'string';

const SUBMIT_CONNECTION_CUT_SEND_LIMIT = 3;

class ConsoleSubmitConnectionCutError extends ConsoleNetworkError {}

class ConsoleSubmitManualRetryError extends Error {}

const deliverConsoleActionRequest = async (
  action: ConsoleOfflineQueuedAction,
  keepalive: boolean,
  signal: AbortSignal,
  onResponse: (status: number) => void,
): Promise<unknown> => {
  let response: Response;
  const requestStartedAt = performance.now();
  const afterActionId = predecessorIdOf(action);
  try {
    response = await sharedConsoleRequestPriorityGate.runForegroundWrite(() =>
      fetch(action.apiPath, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...action.requestBody,
          actionId: action.id,
          ...(afterActionId === undefined ? {} : { afterActionId }),
          ...(CONSOLE_ACTION_ACCEPTS_IN_PROGRESS_PATHS.has(action.apiPath)
            ? { acceptsInProgress: true }
            : {}),
          ...(action.apiPath === CREATE_ISSUE_OPERATION_PATH
            ? { enqueuedAgeMs: Date.now() - action.enqueuedAt }
            : {}),
        }),
        signal,
        ...(keepalive ? { keepalive: true } : {}),
      }),
    );
  } catch (cause: unknown) {
    const message = cause instanceof Error ? cause.message : String(cause);
    if (
      CONSOLE_ACTION_ACCEPTS_IN_PROGRESS_PATHS.has(action.apiPath) ||
      action.apiPath === '/api/issuebody'
    )
      throw new ConsoleSubmitConnectionCutError(message);
    throw new ConsoleNetworkError(message);
  }
  onResponse(response.status);
  announceServerReachable(requestStartedAt);
  const payload = await readResponsePayload(response).catch(
    (cause: unknown) => {
      throw new ConsoleSubmitConnectionCutError(
        cause instanceof Error ? cause.message : String(cause),
      );
    },
  );
  clearUnansweredConsoleActionSend(action.id);
  if (!response.ok) {
    const reason =
      typeof payload === 'object' && payload !== null && 'error' in payload
        ? String((payload as { error: unknown }).error)
        : typeof payload === 'string' && payload.length > 0
          ? payload
          : `HTTP ${response.status}`;
    const rateLimitSuffix =
      typeof payload === 'object' &&
      payload !== null &&
      typeof (payload as { rateLimitResetAt?: unknown }).rateLimitResetAt ===
        'string'
        ? `; Rate limit resets at ${(payload as Record<string, unknown>).rateLimitResetAt as string}.`
        : '';
    throw new ConsoleOperationRejectedError(
      `${reason}${rateLimitSuffix}`,
      typeof payload === 'object' &&
        payload !== null &&
        typeof (payload as { commentPosted?: unknown }).commentPosted ===
          'boolean'
        ? ((payload as Record<string, unknown>).commentPosted as boolean)
        : null,
      response.status,
      isRecord(payload) ? payload : null,
    );
  }
  if (
    typeof payload !== 'object' ||
    payload === null ||
    Array.isArray(payload)
  ) {
    throw new ConsoleOperationRejectedError(
      typeof payload === 'string' && payload.length > 0
        ? payload
        : `HTTP ${response.status}`,
      null,
      response.status,
    );
  }
  if ('ok' in payload && (payload as { ok: unknown }).ok === false) {
    const errorPayload: Record<string, unknown> | null = isRecord(payload)
      ? payload
      : null;
    const reason =
      errorPayload !== null && typeof errorPayload.error === 'string'
        ? errorPayload.error
        : `HTTP ${response.status}`;
    const rateLimitSuffix =
      errorPayload !== null && typeof errorPayload.rateLimitResetAt === 'string'
        ? `; Rate limit resets at ${errorPayload.rateLimitResetAt}.`
        : '';
    throw new ConsoleOperationRejectedError(
      `${reason}${rateLimitSuffix}`,
      typeof (payload as { commentPosted?: unknown }).commentPosted ===
        'boolean'
        ? ((payload as Record<string, unknown>).commentPosted as boolean)
        : null,
      response.status,
      isRecord(payload) ? payload : null,
    );
  }
  notifyElapsedCommentFailure(payload, action.itemUrl);
  return payload;
};

const recordConsoleActionResult = (
  action: ConsoleOfflineQueuedAction,
  payload: unknown,
): void => {
  overlayCloseSuccessRecord(action.requestBody, payload);
  if (
    action.apiPath === CREATE_ISSUE_OPERATION_PATH &&
    typeof payload === 'object' &&
    payload !== null &&
    (payload as { ok?: unknown }).ok === true &&
    typeof (payload as { issueUrl?: unknown }).issueUrl === 'string'
  ) {
    publishConsoleCreatedTaskUrl((payload as { issueUrl: string }).issueUrl);
  }
};

export const deliverConsoleAction = async (
  action: ConsoleOfflineQueuedAction,
  keepalive = false,
): Promise<unknown> => {
  const existingDelivery = inFlightDeliveries.get(action.id);
  if (existingDelivery !== undefined) return existingDelivery;
  const delivery = (async (): Promise<unknown> => {
    assertNoUnfinishedUploadPlaceholderInRequest(action.requestBody);
    if (action.apiPath === CREATE_TASK_WITH_ATTACHMENTS_PATH) {
      await deliverAttachmentTask(action);
      return undefined;
    }
    const held = requestBodyHasHeldAttachments(action.requestBody)
      ? await uploadHeldAttachmentsInRequestBody({
          requestBody: action.requestBody,
          store: attachmentBlobStore,
          uploadFile: uploadConsoleAttachmentFile(
            String(action.requestBody.pjcode),
            action.itemUrl,
          ),
        })
      : null;
    const deliveredAction =
      held === null ? action : { ...action, requestBody: held.requestBody };
    const controller = new AbortController();
    deliveryControllers.set(action.id, controller);
    const timer = setTimeout(() => {
      controller.abort();
    }, SUBMIT_REQUEST_TIMEOUT_MS);
    let payload: unknown;
    let responseStatus: number | undefined;
    try {
      payload = await Promise.race([
        (async () => {
          const marked = recordConsoleActionSend(action.id);
          if (marked !== undefined) await marked;
          if (controller.signal.aborted) throw new ConsoleSubmitTimeoutError();
          return deliverConsoleActionRequest(
            deliveredAction,
            keepalive,
            controller.signal,
            (status) => {
              responseStatus = status;
            },
          );
        })(),
        new Promise<never>((_resolve, reject) => {
          controller.signal.addEventListener(
            'abort',
            () => reject(new ConsoleSubmitTimeoutError()),
            { once: true },
          );
        }),
      ]);
    } catch (cause: unknown) {
      if (controller.signal.aborted) {
        if (
          responseStatus !== undefined &&
          (responseStatus < 200 || responseStatus >= 300)
        )
          throw new ConsoleOperationRejectedError(
            `The server response could not be read (HTTP ${responseStatus}).`,
            null,
            responseStatus,
          );
        if (responseStatus !== undefined)
          throw new ConsoleSubmitConnectionCutError(
            `The server response could not be read (HTTP ${responseStatus}).`,
          );
        throw new ConsoleSubmitTimeoutError();
      }
      throw cause;
    } finally {
      clearTimeout(timer);
      if (deliveryControllers.get(action.id) === controller)
        deliveryControllers.delete(action.id);
    }
    if (held !== null) {
      await discardHeldAttachments(held.heldIds, attachmentBlobStore);
    }
    recordConsoleActionResult(action, payload);
    return payload;
  })();
  inFlightDeliveries.set(action.id, delivery);
  delivery
    .then(undefined, () => undefined)
    .finally(() => {
      if (inFlightDeliveries.get(action.id) === delivery) {
        inFlightDeliveries.delete(action.id);
      }
    });
  return delivery;
};

const acceptPersistedConsoleAction = async (id: string): Promise<void> => {
  const queued = persistedActions.find((entry) => entry.id === id);
  if (
    queued === undefined ||
    queued.apiPath === CREATE_TASK_WITH_ATTACHMENTS_PATH ||
    acceptedActions.has(id)
  )
    return;
  clearUnansweredConsoleActionSend(id);
  const action = { ...queued };
  delete action.sentOnce;
  delete action.unansweredSendCount;
  acceptedActions.set(id, action);
  persistedActions = persistedActions.filter((entry) => entry.id !== id);
  const queueWrite = awaitPersistedConsoleAction(id);
  const write = durableAcceptedConsoleActionStore
    .putAction(action)
    .then(() => queueWrite)
    .then(() => removeSubmitRowWithAudit(id, 'delivered'));
  trackPersistedWrite(action, write, 'remove');
  notifyConsoleActionQueueChanged();
  try {
    await write;
    startAcceptedActionPolling(action);
  } catch (cause: unknown) {
    acceptedActions.delete(id);
    if (!persistedActions.some((entry) => entry.id === id))
      persistedActions.push(queued);
    notifyConsoleActionQueueChanged();
    throw cause;
  }
};

subscribeConsoleActionAccepted((id) => {
  void acceptPersistedConsoleAction(id).catch((cause: unknown) => {
    console.error('Failed to save an accepted action:', cause);
  });
});

const acceptedActionPolls = new Map<string, AbortController>();

const waitForAcceptedActionPoll = (
  signal: AbortSignal,
  delayMs = SUBMIT_STATUS_POLL_INTERVAL_MS,
): Promise<void> =>
  new Promise((resolve) => {
    const finish = (): void => {
      clearTimeout(timer);
      signal.removeEventListener('abort', finish);
      resolve();
    };
    const timer = setTimeout(finish, delayMs);
    signal.addEventListener('abort', finish, { once: true });
    if (signal.aborted) finish();
  });

const startAcceptedActionPolling = (
  action: ConsoleOfflineQueuedAction,
): void => {
  if (
    acceptedActionPolls.has(action.id) ||
    consoleActionQueueChangedListeners.size === 0
  )
    return;
  const controller = new AbortController();
  acceptedActionPolls.set(action.id, controller);
  const poll = async (): Promise<void> => {
    await waitForAcceptedActionPoll(controller.signal, 0);
    while (acceptedActions.has(action.id) && !controller.signal.aborted) {
      try {
        await deliverUntilAnsweredOrOffline(
          action,
          false,
          true,
          controller.signal,
        );
      } catch (error: unknown) {
        if (controller.signal.aborted || !acceptedActions.has(action.id))
          return;
        if (error instanceof ConsoleNetworkError) {
          await waitForAcceptedActionPoll(controller.signal);
          continue;
        }
        markPersistedSubmitFailed(
          action.id,
          error instanceof Error ? error.message : String(error),
        );
        notifyConsoleActionQueueChanged();
        notifyConsolePersistedSubmitFailure(action, error);
        return;
      }
      if (controller.signal.aborted || !acceptedActions.has(action.id)) return;
      removePersistedConsoleAction(action.id, 'delivered');
      notifyConsoleActionDelivered(action);
      notifyConsoleActionQueueChanged();
    }
  };
  void poll().finally(() => {
    if (acceptedActionPolls.get(action.id) === controller)
      acceptedActionPolls.delete(action.id);
  });
};

export const deliverPersistedConsoleAction = async (
  action: ConsoleOfflineQueuedAction,
  keepalive = false,
): Promise<unknown> => {
  if (inFlightActionIds.has(action.id)) return undefined;
  inFlightActionIds.add(action.id);
  try {
    await awaitPersistedConsoleAction(action.id);
    submitKeepalive = keepalive;
    const result = await deliverUntilAnsweredOrOffline(action);
    removePersistedConsoleAction(action.id, 'delivered');
    notifyConsoleActionQueueChanged();
    return result;
  } catch (error) {
    if (
      acceptedActions.has(action.id) &&
      !(error instanceof ConsoleNetworkError)
    ) {
      markPersistedSubmitFailed(
        action.id,
        error instanceof Error ? error.message : String(error),
      );
      notifyConsoleActionQueueChanged();
    }
    throw error;
  } finally {
    inFlightActionIds.delete(action.id);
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
let explicitFlushVersion = 0;
const statusRetryWakeups = new Set<() => void>();

const deliverUntilAnsweredOrOffline = async (
  action: ConsoleOfflineQueuedAction,
  returnWhenAccepted = false,
  acceptedOnly = false,
  signal?: AbortSignal,
): Promise<unknown> => {
  const current =
    persistedActions.find((entry) => entry.id === action.id) ?? action;
  const tracksUnansweredSends =
    CONSOLE_ACTION_ACCEPTS_IN_PROGRESS_PATHS.has(action.apiPath) ||
    action.apiPath === '/api/issuebody';
  let unansweredSends = unansweredSendCountOf(current);
  let inProgressWaitedMs = 0;
  let statusTransportFailures = 0;
  let observedFlushVersion = explicitFlushVersion;
  let sendNeeded = unansweredSends === 0 && !acceptedActions.has(action.id);
  let sendError: ConsoleNetworkError | undefined;
  if (sendNeeded && action.sentOnce === false) await probeConsoleOnline();
  for (;;) {
    if (signal?.aborted || (acceptedOnly && !acceptedActions.has(action.id)))
      return undefined;
    if (sendNeeded) {
      try {
        if (tracksUnansweredSends) unansweredSends += 1;
        const result = await deliverConsoleAction(action, submitKeepalive);
        if (isAcceptedActionResponse(result)) {
          await acceptPersistedConsoleAction(action.id);
          notifyConsoleActionQueueChanged();
          if (returnWhenAccepted) return result;
          sendNeeded = false;
          continue;
        }
        return result;
      } catch (error: unknown) {
        if (
          !(error instanceof ConsoleSubmitTimeoutError) &&
          !(error instanceof ConsoleSubmitConnectionCutError)
        )
          throw error;
        sendError = error;
        if (
          !persistedActions.some((entry) => entry.id === action.id) &&
          !acceptedActions.has(action.id)
        )
          throw error;
      }
      try {
        await probeConsoleOnline();
      } catch (probeCause: unknown) {
        throw new ConsoleNetworkError(
          probeCause instanceof Error ? probeCause.message : String(probeCause),
        );
      }
    }
    let status: ConsoleActionStateResponse;
    try {
      status = await askServerActionState(action.id, signal);
    } catch (statusCause: unknown) {
      if (
        statusCause instanceof ConsoleActionStatusTransportError &&
        tracksUnansweredSends &&
        !acceptedActions.has(action.id)
      ) {
        try {
          await probeConsoleOnline();
        } catch {
          throw statusCause;
        }
        statusTransportFailures += 1;
        if (statusTransportFailures >= SUBMIT_CONNECTION_CUT_SEND_LIMIT)
          throw new ConsoleSubmitManualRetryError(statusCause.message);
        const controller = signal === undefined ? new AbortController() : null;
        if (controller !== null) deliveryControllers.set(action.id, controller);
        const waitSignal = signal ?? controller?.signal;
        if (
          waitSignal !== undefined &&
          observedFlushVersion === explicitFlushVersion
        ) {
          await new Promise<void>((resolve) => {
            const wake = (): void => {
              clearTimeout(timer);
              waitSignal.removeEventListener('abort', wake);
              statusRetryWakeups.delete(wake);
              resolve();
            };
            const timer = setTimeout(wake, 1_000);
            statusRetryWakeups.add(wake);
            waitSignal.addEventListener('abort', wake, { once: true });
            if (waitSignal.aborted) wake();
          });
        }
        observedFlushVersion = explicitFlushVersion;
        if (
          controller !== null &&
          deliveryControllers.get(action.id) === controller
        )
          deliveryControllers.delete(action.id);
        if (waitSignal?.aborted) return undefined;
        sendNeeded = false;
        continue;
      }
      if (acceptedActions.has(action.id)) throw statusCause;
      if (!(statusCause instanceof ConsoleActionStatusResponseError))
        throw statusCause;
      try {
        await probeConsoleOnline();
      } catch (probeCause: unknown) {
        throw new ConsoleNetworkError(
          probeCause instanceof Error ? probeCause.message : String(probeCause),
        );
      }
      if (!tracksUnansweredSends) unansweredSends += 1;
      if (unansweredSends >= SUBMIT_CONNECTION_CUT_SEND_LIMIT)
        throw new ConsoleSubmitManualRetryError(
          statusCause instanceof Error
            ? statusCause.message
            : new ConsoleSubmitUnansweredError().message,
        );
      sendError =
        statusCause instanceof ConsoleNetworkError
          ? statusCause
          : new ConsoleNetworkError(String(statusCause));
      sendNeeded = true;
      continue;
    }
    statusTransportFailures = 0;
    if (status.state === 'in_progress') {
      if (
        returnWhenAccepted &&
        sendableSubmitsInPressOrder().some(
          (next) =>
            next.id !== action.id &&
            next.failedReason === undefined &&
            deliveryKeyOf(next) === deliveryKeyOf(action),
        )
      ) {
        await acceptPersistedConsoleAction(action.id);
        return { state: 'in_progress', actionId: action.id };
      }
      const remainingWaitMs =
        SUBMIT_IN_PROGRESS_MAX_WAIT_MS - inProgressWaitedMs;
      const controller = signal === undefined ? new AbortController() : null;
      if (controller !== null) deliveryControllers.set(action.id, controller);
      const waitSignal = signal ?? controller?.signal;
      const waitResult = await new Promise<'poll' | 'limit'>((resolve) => {
        let settled = false;
        let pollTimer: ReturnType<typeof setTimeout>;
        let limitTimer: ReturnType<typeof setTimeout>;
        const settle = (result: 'poll' | 'limit'): void => {
          if (settled) return;
          settled = true;
          clearTimeout(pollTimer);
          clearTimeout(limitTimer);
          waitSignal?.removeEventListener('abort', abort);
          resolve(result);
        };
        const abort = (): void => settle('poll');
        waitSignal?.addEventListener('abort', abort, { once: true });
        pollTimer = setTimeout(
          () => settle('poll'),
          SUBMIT_STATUS_POLL_INTERVAL_MS,
        );
        limitTimer = setTimeout(
          () => settle('limit'),
          Math.max(0, remainingWaitMs),
        );
      });
      if (
        controller !== null &&
        deliveryControllers.get(action.id) === controller
      )
        deliveryControllers.delete(action.id);
      if (waitSignal?.aborted === true) return undefined;
      if (waitResult === 'limit') {
        throw new ConsoleSubmitStillInProgressError();
      }
      inProgressWaitedMs += SUBMIT_STATUS_POLL_INTERVAL_MS;
      sendNeeded = false;
      continue;
    }
    if (status.state === 'failed') {
      const result = isRecord(status.result) ? status.result : null;
      const statusCode =
        typeof status.statusCode === 'number' ? status.statusCode : 500;
      const error =
        typeof result?.error === 'string' ? result.error : status.error;
      const rateLimitSuffix =
        typeof result?.rateLimitResetAt === 'string'
          ? `; Rate limit resets at ${result.rateLimitResetAt}.`
          : '';
      throw new ConsoleOperationRejectedError(
        `${error ?? 'Action failed'}${rateLimitSuffix}`,
        typeof result?.commentPosted === 'boolean'
          ? result.commentPosted
          : null,
        statusCode,
        result,
      );
    }
    if (status.state === 'completed') {
      if (status.result !== undefined) {
        notifyElapsedCommentFailure(status.result, action.itemUrl);
        recordConsoleActionResult(action, status.result);
        return status.result;
      }
      if (
        acceptedOnly ||
        unansweredSends >= SUBMIT_CONNECTION_CUT_SEND_LIMIT ||
        !(sendError instanceof ConsoleSubmitTimeoutError)
      )
        return undefined;
      sendNeeded = true;
      continue;
    }
    if (acceptedActions.has(action.id))
      throw new ConsoleOperationRejectedError(
        'The server no longer has the accepted action result.',
        null,
        409,
      );
    sendNeeded = true;
    if (!tracksUnansweredSends && sendError !== undefined) unansweredSends += 1;
    if (unansweredSends >= SUBMIT_CONNECTION_CUT_SEND_LIMIT)
      throw new ConsoleSubmitManualRetryError(
        sendError instanceof ConsoleSubmitTimeoutError
          ? new ConsoleSubmitUnansweredError().message
          : (sendError?.message ?? new ConsoleSubmitUnansweredError().message),
      );
  }
};

type ConsoleActionDeliveredListener = (
  action: ConsoleOfflineQueuedAction,
) => void;

const consoleActionDeliveredListeners =
  new Set<ConsoleActionDeliveredListener>();

export const subscribeConsoleActionDelivered = (
  listener: ConsoleActionDeliveredListener,
): (() => void) => {
  consoleActionDeliveredListeners.add(listener);
  return () => {
    consoleActionDeliveredListeners.delete(listener);
  };
};

const notifyConsoleActionDelivered = (
  action: ConsoleOfflineQueuedAction,
): void => {
  for (const listener of consoleActionDeliveredListeners) {
    listener(action);
  }
};

const persistedSubmitQueue =
  createPersistentSubmitQueue<ConsoleOfflineQueuedAction>({
    store: {
      load: sendableSubmitsInPressOrder,
      save: (actions) =>
        savePersistedConsoleActions(mergeSaveWithHeldSubmits(actions)),
    },
    deliver: async (action) => {
      await awaitPersistedConsoleAction(action.id);
      const result = await deliverUntilAnsweredOrOffline(action, true);
      if (!isAcceptedActionResponse(result)) {
        removePersistedConsoleAction(action.id, 'delivered');
        try {
          await awaitPersistedConsoleAction(action.id);
        } catch (error) {
          console.error('Failed to await delivered console action:', error);
        }
        notifyConsoleActionDelivered(action);
        return;
      }
      startAcceptedActionPolling(action);
    },
    isDeferral: (cause: unknown): boolean =>
      cause instanceof HeldUploadWaitingError,
    isNetworkFailure: (cause: unknown): boolean =>
      cause instanceof TypeError || cause instanceof ConsoleNetworkError,
    isDefinitiveRefusal: (cause: unknown): boolean =>
      cause instanceof ConsoleAttachmentPermanentFailureError ||
      cause instanceof ConsoleSubmitManualRetryError ||
      (cause instanceof ConsoleOperationRejectedError &&
        isDefinitiveRefusalStatus(cause.httpStatus)),
    describeFailure: (cause: unknown): string =>
      cause instanceof Error ? cause.message : String(cause),
  });

let heldUploadRetryTimer: ReturnType<typeof setTimeout> | null = null;

const scheduleHeldUploadRetry = (action: ConsoleOfflineQueuedAction): void => {
  if (heldUploadRetryTimer !== null) return;
  const nowEpochMs = Date.now();
  const retryTimes = heldAttachmentIdsInRequestBody(action.requestBody).flatMap(
    (heldId) => {
      const retryNotBeforeEpochMs = loadHeldAttachmentRetryTime(heldId);
      return retryNotBeforeEpochMs !== null &&
        retryNotBeforeEpochMs > nowEpochMs
        ? [retryNotBeforeEpochMs]
        : [];
    },
  );
  if (retryTimes.length === 0) return;
  heldUploadRetryTimer = setTimeout(
    () => {
      heldUploadRetryTimer = null;
      void flushPersistedConsoleActions();
    },
    Math.max(...retryTimes) - nowEpochMs + 1000,
  );
};

export const flushPersistedConsoleActions = async (
  options?: PersistedSubmitFlushOptions,
): Promise<PersistentSubmitFlushOutcome> => {
  // A direct flush requests an immediate retry, including one already waiting.
  if (options === undefined) {
    explicitFlushVersion += 1;
    for (const wake of statusRetryWakeups) wake();
  }
  options ??= {};
  await refreshPersistedConsoleActions();
  for (const action of acceptedActions.values())
    startAcceptedActionPolling(action);
  submitKeepalive = options.keepalive ?? false;
  return persistedSubmitQueue.flush({
    onDelivered: options.onDelivered,
    onDeferred: (action) => scheduleHeldUploadRetry(action),
    onFailed: (action, cause, kind) => {
      try {
        recordClientDiagnostic({
          type: 'submit_resend_failed',
          actionId: action.id,
          apiPath: action.apiPath,
          reason: kind,
          ...(cause instanceof Error ? errorFieldsOf(cause) : {}),
        });
      } catch (diagnosticCause: unknown) {
        console.error(
          'Failed to record a submit resend failure diagnostic:',
          diagnosticCause,
        );
      }
      options.onFailed?.(action, cause, kind);
    },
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
  const ownKeys = new Set(
    persisted
      .filter((action) => ids.includes(action.id))
      .map((action) => deliveryKeyOf(action)),
  );
  if (ownKeys.size === 0) return false;
  const ownIndex = persisted.findIndex((action) => ids.includes(action.id));
  if (ownIndex <= 0) return false;
  const nowEpochMs = Date.now();
  return persisted
    .slice(0, ownIndex)
    .some(
      (action) =>
        action.failedReason === undefined &&
        ownKeys.has(deliveryKeyOf(action)) &&
        !isBlockedByHeldUploadWait(
          heldAttachmentIdsInRequestBody(action.requestBody),
          loadHeldAttachmentRetryTime,
          nowEpochMs,
        ),
    );
};

export const retryFailedPersistedConsoleAction = (id: string): void => {
  clearUnansweredConsoleActionSend(id);
  savePersistedConsoleActions(
    loadPersistedConsoleActions().map((action) =>
      action.id === id
        ? {
            ...action,
            failedReason: undefined,
            sentOnce: undefined,
            unansweredSendCount: undefined,
            definitiveRefusal: undefined,
            rateLimited: undefined,
            retryNotBeforeEpochMs: undefined,
          }
        : action,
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
