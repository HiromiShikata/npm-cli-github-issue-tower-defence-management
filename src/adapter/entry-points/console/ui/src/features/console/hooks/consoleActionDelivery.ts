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
  hedgeUnansweredConsoleOperations,
  notifyElapsedCommentFailure,
  registerConsoleOperationHedge,
  SUBMIT_HEDGE_DELAY_MS,
  SUBMIT_REQUEST_TIMEOUT_MS,
  subscribeConsoleActionAccepted,
  unregisterConsoleOperationHedge,
} from '../lib/consoleApi';
import {
  CONSOLE_SOCKET_HEDGE_DELAY_MS,
  CONSOLE_STATUS_FETCH_TIMEOUT_MS,
  type ConsoleSocketReply,
  createStatusSocketFallback,
  resolveBeforeDeadline,
  sendConsoleOperationOverStaggeredSockets,
  startConsoleActionRetry,
  stopConsoleActionRetry,
} from '../lib/consoleOperationSocket';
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
import { loadCommentDrafts } from '../logic/commentDraftStorage';
import { publishConsoleCreatedTaskUrl } from '../logic/consoleCreatedTaskUrl';
import {
  failedSubmitAutoRetryDelayMs,
  isAttachmentFilesMissingFailure,
  isDefinitiveRefusalStatus,
} from '../logic/failedSubmitAutoRetry';
import { isBlockedByHeldUploadWait } from '../logic/heldUploadWait';
import {
  createPersistentSubmitQueue,
  deliveryKeyOf,
  type PersistentSubmitFailureKind,
  type PersistentSubmitFlushOutcome,
} from '../logic/persistentSubmitQueue';
import { readUnsentCommentSendRecords } from '../logic/unsentCommentSendRecords';
import {
  discardUnreferencedHeldAttachments,
  type HeldAttachmentReferences,
} from './heldAttachmentReferences';
import {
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

export {
  CREATE_ISSUE_OPERATION_PATH,
  SUBMIT_HEDGE_DELAY_MS,
  SUBMIT_REQUEST_TIMEOUT_MS,
} from '../lib/consoleApi';

const inFlightActionIds = new Set<string>();
const inFlightDeliveries = new Map<string, Promise<unknown>>();
let persistedFlushInProgress = false;
let persistedFlushCompletion: Promise<void> | null = null;
let resolvePersistedFlushCompletion: (() => void) | null = null;
const durablePutAction = durableSubmitQueueStore.putAction.bind(
  durableSubmitQueueStore,
);
const deferredProjectSettingsRemovals = new Set<Promise<void>>();

export const isConsoleActionInFlight = (id: string): boolean =>
  inFlightDeliveries.has(id) || persistedDeliveryPromises.has(id);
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
const projectSettingsRecoveryWrites = new Map<string, Promise<void>>();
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

const loadHeldAttachmentReferences = (): HeldAttachmentReferences => ({
  queuedRequestBodies: [...persistedActions, ...acceptedActions.values()].map(
    (action) => action.requestBody,
  ),
  draftBodies: [
    ...loadCommentDrafts().values(),
    ...readUnsentCommentSendRecords().map((record) => record.body),
  ],
});

export const discardHeldAttachmentsUnlessReferenced = (
  heldIds: ReadonlyArray<string>,
): Promise<void> =>
  discardUnreferencedHeldAttachments({
    heldIds,
    store: attachmentBlobStore,
    loadReferences: loadHeldAttachmentReferences,
  });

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
    const versionBeforeRead = queueVersion;
    await whenPersistedWritesSettled();
    const stored = await durableSubmitQueueStore.listActions();
    if (versionBeforeRead === queueVersion) {
      const storedIds = new Set(stored.map((action) => action.id));
      const notYetDurable = persistedActions.filter(
        (action) =>
          action.projectItemId.startsWith('project-settings:') &&
          !storedIds.has(action.id) &&
          committedWriteByActionId.has(action.id),
      );
      persistedActions = [
        ...stored.filter((action) => !acceptedActions.has(action.id)),
        ...notYetDurable.filter((action) => !acceptedActions.has(action.id)),
      ];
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

export const pendingConsoleActionQueueHydration = (): Promise<void> | null =>
  hydration;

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
  let replacedInFlight = false;
  const replaced = action.projectItemId.startsWith('project-settings:')
    ? existing.filter(
        (entry) =>
          entry.projectItemId === action.projectItemId &&
          entry.id !== action.id,
      )
    : [];
  if (action.projectItemId.startsWith('project-settings:')) {
    const replacedInFlightEntries = replaced.filter((entry) =>
      isConsoleActionInFlight(entry.id),
    );
    persistedActions = existing.filter(
      (entry) =>
        entry.projectItemId !== action.projectItemId ||
        entry.id === action.id ||
        replacedInFlightEntries.some((inFlight) => inFlight.id === entry.id),
    );
    replacedInFlight =
      replacedInFlightEntries.length > 0 || persistedFlushInProgress;
  }
  if (existing.some((entry) => entry.id === action.id)) {
    savePersistedConsoleActions(
      persistedActions.map((entry) =>
        entry.id === action.id ? action : entry,
      ),
    );
    if (replacedInFlight) deliverPersistedConsoleActionInBackground(action);
    return;
  }
  savePersistedConsoleActions([...persistedActions, action]);
  if (replaced.length > 0) {
    for (const entry of replaced)
      supersededByNewerSaveId.set(entry.id, action.id);
    const newerWrite = awaitPersistedConsoleAction(action.id);
    newerWrite.then(
      async () => {
        projectSettingsRecoveryWrites.delete(action.id);
        const removeReplaced = async (): Promise<void> => {
          if (persistedFlushInProgress && persistedFlushCompletion !== null)
            await persistedFlushCompletion;
          for (const entry of replaced) {
            const previousWrite = awaitPersistedConsoleAction(entry.id);
            const removal = previousWrite.then(
              () => removeSubmitRowWithAudit(entry.id, 'undone'),
              () => removeSubmitRowWithAudit(entry.id, 'undone'),
            );
            trackPersistedRemoval(entry.id, removal);
          }
        };
        const removal = removeReplaced();
        deferredProjectSettingsRemovals.add(removal);
        removal.finally(() => deferredProjectSettingsRemovals.delete(removal));
      },
      () => {
        for (const entry of replaced)
          if (supersededByNewerSaveId.get(entry.id) === action.id)
            supersededByNewerSaveId.delete(entry.id);
        const recovery = Promise.all(
          replaced.map((entry) => durablePutAction(entry)),
        ).then(() => {
          savePersistedConsoleActions([
            ...loadPersistedConsoleActions().filter(
              (queuedAction) => queuedAction.id !== action.id,
            ),
            ...replaced,
          ]);
        });
        projectSettingsRecoveryWrites.set(action.id, recovery);
      },
    );
  }
  if (replacedInFlight)
    queueMicrotask(() => deliverPersistedConsoleActionInBackground(action));
};

export const persistConsoleActionAndWait = (
  action: ConsoleOfflineQueuedAction,
  source: ClientDiagnosticSource = 'unspecified',
): Promise<void> => {
  persistConsoleAction(action, source);
  return awaitPersistedConsoleAction(action.id);
};

export const persistConsoleProjectSettingsActionAndWait = async (
  action: ConsoleOfflineQueuedAction,
): Promise<void> => {
  persistConsoleAction(action);
  try {
    await awaitPersistedConsoleAction(action.id);
  } catch (cause: unknown) {
    await projectSettingsRecoveryWrites.get(action.id);
    projectSettingsRecoveryWrites.delete(action.id);
    throw cause;
  }
};

export const markPersistedSubmitFailed = (id: string, reason: string): void => {
  stopConsoleActionRetry(id);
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
  stopConsoleActionRetry(id);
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
  const removedOrAccepted = removed ?? accepted;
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
  if (
    removedOrAccepted !== undefined &&
    (reason === 'discarded' || reason === 'delivered')
  ) {
    void discardHeldAttachmentsUnlessReferenced(
      heldAttachmentIdsInRequestBody(removedOrAccepted.requestBody),
    );
  }
  if (reason === 'delivered') {
    if (removedOrAccepted !== undefined)
      overlayActionDeliveredRecord(removedOrAccepted.requestBody);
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

export class ConsoleSubmitTimeoutError extends ConsoleNetworkError {
  constructor() {
    super(`Submit request timed out after ${SUBMIT_REQUEST_TIMEOUT_MS} ms`);
    this.name = 'ConsoleSubmitTimeoutError';
  }
}

export const SUBMIT_TIMEOUTS_BEFORE_RETRYABLE_FAILURE = Math.max(
  1,
  Math.floor(failedSubmitAutoRetryDelayMs(0) / SUBMIT_REQUEST_TIMEOUT_MS),
);

export class ConsoleSubmitUnansweredError extends Error {
  constructor() {
    super(
      `Submit got no answer within ${SUBMIT_REQUEST_TIMEOUT_MS} ms on ${SUBMIT_TIMEOUTS_BEFORE_RETRYABLE_FAILURE} sends while the console server was reachable`,
    );
    this.name = 'ConsoleSubmitUnansweredError';
  }
}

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

const SUBMIT_STATUS_RETRY_PAUSE_MS = 500;

const fetchActionStateReply = async (
  actionId: string,
  signal?: AbortSignal,
): Promise<ConsoleSocketReply | null> => {
  const controller = new AbortController();
  const abort = (): void => controller.abort();
  signal?.addEventListener('abort', abort, { once: true });
  try {
    return await resolveBeforeDeadline(
      (async () => {
        try {
          const response = await fetch(CONSOLE_ACTION_STATUS_PATH, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ actionId }),
            signal: controller.signal,
          });
          return {
            statusCode: response.status,
            payload: await readResponsePayload(response),
          };
        } catch (cause: unknown) {
          throw new ConsoleNetworkError(
            cause instanceof Error ? cause.message : String(cause),
          );
        }
      })(),
      CONSOLE_STATUS_FETCH_TIMEOUT_MS,
      controller,
    );
  } finally {
    signal?.removeEventListener('abort', abort);
  }
};

const askServerActionState = async (
  actionId: string,
  signal?: AbortSignal,
): Promise<ConsoleActionStateResponse> => {
  const requestStartedAt = performance.now();
  const status = createStatusSocketFallback({
    apiPath: CONSOLE_ACTION_STATUS_PATH,
    body: { actionId },
    signal,
  });
  let reply: ConsoleSocketReply | null = null;
  while (reply === null) {
    if (signal?.aborted === true)
      throw new ConsoleNetworkError('The submit status request was aborted.');
    reply = await status.ask(() => fetchActionStateReply(actionId, signal));
    if (reply === null) {
      if (typeof WebSocket === 'undefined')
        throw new ConsoleNetworkError(
          'The console could not confirm the submit status.',
        );
      await new Promise<void>((resolve) =>
        setTimeout(resolve, SUBMIT_STATUS_RETRY_PAUSE_MS),
      );
    }
  }
  announceServerReachable(requestStartedAt);
  const payload = reply.payload;
  if (
    reply.statusCode < 200 ||
    reply.statusCode >= 300 ||
    typeof payload !== 'object' ||
    payload === null ||
    (payload as { ok?: unknown }).ok !== true ||
    !['in_progress', 'completed', 'failed', 'unknown'].includes(
      (payload as { state?: unknown }).state as string,
    )
  ) {
    throw new ConsoleNetworkError(
      `The console could not confirm the submit status (HTTP ${reply.statusCode}).`,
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

const deliverConsoleActionRequest = async (
  action: ConsoleOfflineQueuedAction,
  keepalive: boolean,
  signal: AbortSignal,
  requestBody: Record<string, unknown>,
  useSocket = false,
): Promise<unknown> => {
  let response: Response;
  let requestStartedAt: number;
  try {
    requestStartedAt = performance.now();
    const result = useSocket
      ? await sendConsoleOperationOverStaggeredSockets({
          apiPath: action.apiPath,
          body: requestBody,
          predecessorActionId: action.predecessorActionId,
          signal,
        })
      : null;
    response =
      result !== null
        ? ({
            ok: result.statusCode >= 200 && result.statusCode < 300,
            status: result.statusCode,
            text: async () => JSON.stringify(result.payload),
          } as Response)
        : await sharedConsoleRequestPriorityGate.runForegroundWrite(() =>
            fetch(action.apiPath, {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                ...(action.predecessorActionId === undefined
                  ? {}
                  : {
                      'x-console-predecessor-action-id':
                        action.predecessorActionId,
                    }),
              },
              body: JSON.stringify(requestBody),
              signal,
              ...(keepalive ? { keepalive: true } : {}),
            }),
          );
  } catch (cause: unknown) {
    throw new ConsoleNetworkError(
      cause instanceof Error ? cause.message : String(cause),
    );
  }
  announceServerReachable(requestStartedAt);
  const payload: unknown = await readResponsePayload(response);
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
    stopConsoleActionRetry(action.id);
    deliveryControllers.set(action.id, controller);
    const requestBody = {
      ...deliveredAction.requestBody,
      actionId: deliveredAction.id,
      ...(CONSOLE_ACTION_ACCEPTS_IN_PROGRESS_PATHS.has(deliveredAction.apiPath)
        ? { acceptsInProgress: true }
        : {}),
      ...(deliveredAction.apiPath === CREATE_ISSUE_OPERATION_PATH
        ? { enqueuedAgeMs: Date.now() - deliveredAction.enqueuedAt }
        : {}),
    };
    const socketAvailable = typeof WebSocket !== 'undefined' && held === null;
    const timeoutTimer = setTimeout(() => {
      if (socketAvailable)
        startConsoleActionRetry({
          actionId: action.id,
          apiPath: action.apiPath,
          body: requestBody,
          predecessorActionId: action.predecessorActionId,
        });
      controller.abort();
    }, SUBMIT_REQUEST_TIMEOUT_MS);
    let payload: unknown;
    let socketTimer: ReturnType<typeof setTimeout> | undefined;
    let secondStarted = false;
    let failedRequestCount = 0;
    let firstRequestError: unknown;
    let resolveOutcome: (payload: unknown) => void = () => undefined;
    let rejectOutcome: (cause: unknown) => void = () => undefined;
    const outcome = new Promise<unknown>((resolve, reject) => {
      resolveOutcome = resolve;
      rejectOutcome = reject;
    });
    let finished = false;
    const startRequest = (useSocket = false): void => {
      void deliverConsoleActionRequest(
        deliveredAction,
        keepalive,
        controller.signal,
        requestBody,
        useSocket && socketAvailable,
      ).then(
        (requestPayload) => {
          resolveOutcome(requestPayload);
        },
        (cause: unknown) => {
          if (finished) return;
          if (cause instanceof ConsoleOperationRejectedError) {
            rejectOutcome(cause);
            return;
          }
          if (useSocket) return;
          failedRequestCount += 1;
          firstRequestError ??= cause;
          if (!secondStarted || failedRequestCount === 2)
            rejectOutcome(firstRequestError);
        },
      );
    };
    const hedge = (): void => {
      if (
        finished ||
        secondStarted ||
        controller.signal.aborted ||
        (typeof document !== 'undefined' &&
          document.visibilityState !== 'visible')
      )
        return;
      secondStarted = true;
      startRequest();
      if (socketAvailable)
        socketTimer = setTimeout(
          () => startRequest(true),
          CONSOLE_SOCKET_HEDGE_DELAY_MS,
        );
    };
    registerConsoleOperationHedge(action.id, hedge);
    const hedgeTimer = setTimeout(() => {
      if (
        typeof document === 'undefined' ||
        document.visibilityState !== 'hidden'
      )
        hedge();
    }, SUBMIT_HEDGE_DELAY_MS);
    try {
      controller.signal.addEventListener(
        'abort',
        () => rejectOutcome(new ConsoleSubmitTimeoutError()),
        { once: true },
      );
      startRequest();
      payload = await outcome;
    } catch (cause: unknown) {
      if (controller.signal.aborted) {
        throw new ConsoleSubmitTimeoutError();
      }
      throw cause;
    } finally {
      finished = true;
      controller.abort();
      clearTimeout(timeoutTimer);
      clearTimeout(hedgeTimer);
      clearTimeout(socketTimer);
      unregisterConsoleOperationHedge(action.id, hedge);
      if (deliveryControllers.get(action.id) === controller)
        deliveryControllers.delete(action.id);
    }
    if (held !== null && !isAcceptedActionResponse(payload)) {
      await discardHeldAttachmentsUnlessReferenced(held.heldIds);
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

export const hedgeUnansweredDirectSends = (): void => {
  hedgeUnansweredConsoleOperations();
};

const acceptPersistedConsoleAction = async (id: string): Promise<void> => {
  const action = persistedActions.find((entry) => entry.id === id);
  if (
    action === undefined ||
    action.apiPath === CREATE_TASK_WITH_ATTACHMENTS_PATH ||
    acceptedActions.has(id)
  )
    return;
  acceptedActions.set(id, action);
  persistedActions = persistedActions.filter((entry) => entry.id !== id);
  const write = durableAcceptedConsoleActionStore
    .putAction(action)
    .then(() => removeSubmitRowWithAudit(id, 'delivered'));
  trackPersistedWrite(action, write, 'remove');
  notifyConsoleActionQueueChanged();
  try {
    await write;
    startAcceptedActionPolling(action);
  } catch (cause: unknown) {
    acceptedActions.delete(id);
    if (!persistedActions.some((entry) => entry.id === id))
      persistedActions.push(action);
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

const persistedDeliveryPromises = new Map<string, Promise<void>>();

const supersededByNewerSaveId = new Map<string, string>();

const isSupersededByDurableNewerSave = async (
  action: ConsoleOfflineQueuedAction,
): Promise<boolean> => {
  const newerId = supersededByNewerSaveId.get(action.id);
  if (newerId === undefined) return false;
  try {
    await awaitPersistedConsoleAction(newerId);
  } catch {
    return false;
  }
  return supersededByNewerSaveId.get(action.id) === newerId;
};

const SUPERSEDED_SAVE = Symbol('superseded-project-save');

const awaitOlderSameProjectDeliveries = async (
  action: ConsoleOfflineQueuedAction,
): Promise<void> => {
  if (!action.projectItemId.startsWith('project-settings:')) return;
  for (;;) {
    const older = [...persistedDeliveryPromises].filter(
      ([id]) =>
        id !== action.id &&
        persistedActions.some(
          (entry) =>
            entry.id === id && entry.projectItemId === action.projectItemId,
        ),
    );
    if (older.length === 0) return;
    await Promise.all(older.map(([, delivery]) => delivery));
  }
};

const trackPersistedDelivery = <T>(
  action: ConsoleOfflineQueuedAction,
  run: () => Promise<T>,
): Promise<T> => {
  const delivery = (async (): Promise<T> => {
    await awaitPersistedConsoleAction(action.id);
    await awaitOlderSameProjectDeliveries(action);
    return run();
  })();
  const settled = delivery.then(
    () => undefined,
    () => undefined,
  );
  persistedDeliveryPromises.set(action.id, settled);
  void settled.then(() => {
    if (persistedDeliveryPromises.get(action.id) === settled)
      persistedDeliveryPromises.delete(action.id);
  });
  return delivery;
};

export const deliverPersistedConsoleAction = async (
  action: ConsoleOfflineQueuedAction,
  keepalive = false,
): Promise<unknown> => {
  if (inFlightActionIds.has(action.id)) return undefined;
  inFlightActionIds.add(action.id);
  try {
    const result = await trackPersistedDelivery(action, async () => {
      if (await isSupersededByDurableNewerSave(action)) return SUPERSEDED_SAVE;
      submitKeepalive = keepalive;
      return deliverUntilAnsweredOrOffline(action);
    });
    if (result === SUPERSEDED_SAVE) return undefined;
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

const deliverPersistedConsoleActionInBackground = (
  action: ConsoleOfflineQueuedAction,
): void => {
  void deliverPersistedConsoleAction(action).catch((cause: unknown) => {
    if (cause instanceof ConsoleSubmitTimeoutError) {
      void persistedSubmitQueue.flush().catch((flushCause: unknown) => {
        console.error(
          'Failed to continue the persisted console action send-timeout path:',
          flushCause,
        );
      });
      return;
    }
    console.error('Failed to deliver persisted console action:', cause);
  });
};

const deliverUntilAnsweredOrOffline = async (
  action: ConsoleOfflineQueuedAction,
  returnWhenAccepted = false,
  acceptedOnly = false,
  signal?: AbortSignal,
): Promise<unknown> => {
  let unansweredSends = 0;
  let inProgressWaitedMs = 0;
  let sendNeeded = !acceptedActions.has(action.id);
  for (;;) {
    if (signal?.aborted || (acceptedOnly && !acceptedActions.has(action.id)))
      return undefined;
    if (sendNeeded) {
      try {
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
        if (!(error instanceof ConsoleSubmitTimeoutError)) throw error;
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
    const status = await askServerActionState(action.id, signal);
    if (status.state === 'in_progress') {
      const remainingWaitMs =
        SUBMIT_IN_PROGRESS_MAX_WAIT_MS - inProgressWaitedMs;
      const waitResult = await new Promise<'poll' | 'limit'>((resolve) => {
        let settled = false;
        let pollTimer: ReturnType<typeof setTimeout>;
        let limitTimer: ReturnType<typeof setTimeout>;
        const settle = (result: 'poll' | 'limit'): void => {
          if (settled) return;
          settled = true;
          clearTimeout(pollTimer);
          clearTimeout(limitTimer);
          signal?.removeEventListener('abort', abort);
          resolve(result);
        };
        const abort = (): void => settle('poll');
        signal?.addEventListener('abort', abort, { once: true });
        pollTimer = setTimeout(
          () => settle('poll'),
          SUBMIT_STATUS_POLL_INTERVAL_MS,
        );
        limitTimer = setTimeout(
          () => settle('limit'),
          Math.max(0, remainingWaitMs),
        );
      });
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
      if (acceptedOnly) return undefined;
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
    if (status.state === 'unknown') {
      unansweredSends += 1;
      if (unansweredSends >= SUBMIT_TIMEOUTS_BEFORE_RETRYABLE_FAILURE) {
        throw new ConsoleSubmitUnansweredError();
      }
    }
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
    deliver: (action) =>
      trackPersistedDelivery(action, async () => {
        if (await isSupersededByDurableNewerSave(action)) return;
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
      }),
    isDeferral: (cause: unknown): boolean =>
      cause instanceof HeldUploadWaitingError,
    isNetworkFailure: (cause: unknown): boolean =>
      cause instanceof TypeError || cause instanceof ConsoleNetworkError,
    isDefinitiveRefusal: (cause: unknown): boolean =>
      cause instanceof ConsoleAttachmentPermanentFailureError ||
      isAttachmentFilesMissingFailure(cause) ||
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
  options: PersistedSubmitFlushOptions = {},
): Promise<PersistentSubmitFlushOutcome> => {
  persistedFlushInProgress = true;
  persistedFlushCompletion = new Promise<void>((resolve) => {
    resolvePersistedFlushCompletion = resolve;
  });
  try {
    await refreshPersistedConsoleActions();
    for (const action of acceptedActions.values())
      startAcceptedActionPolling(action);
    submitKeepalive = options.keepalive ?? false;
    return await persistedSubmitQueue.flush({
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
  } finally {
    persistedFlushInProgress = false;
    resolvePersistedFlushCompletion?.();
    resolvePersistedFlushCompletion = null;
    persistedFlushCompletion = null;
    await Promise.allSettled([...deferredProjectSettingsRemovals]);
  }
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
  savePersistedConsoleActions(
    loadPersistedConsoleActions().map((action) =>
      action.id === id
        ? {
            ...action,
            failedReason: undefined,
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
