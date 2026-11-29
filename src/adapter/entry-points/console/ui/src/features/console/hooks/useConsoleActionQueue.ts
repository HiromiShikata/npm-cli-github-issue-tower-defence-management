import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import {
  COMMENT_OPERATION_PATH,
  ConsoleNetworkError,
  ConsoleOperationRejectedError,
} from '../lib/consoleApi';
import {
  pauseConsoleItemDetailPrefetch,
  resumeConsoleItemDetailPrefetch,
  setItemDetailPrefetchNetworkFailureHandler,
} from '../lib/consoleItemDetailPrefetch';
import { consoleReloadGate } from '../lib/consoleReloadGate';
import {
  ACTION_TOAST_DELAY_MS,
  type ConsoleToastColor,
} from '../logic/actionToast';
import { clearAllCommentExpandedStates } from '../logic/commentExpandedStorage';
import type { PersistentSubmitFailureKind } from '../logic/persistentSubmitQueue';
import {
  deliverPersistedConsoleAction,
  flushPersistedConsoleActions,
  hasPendingPersistedConsoleActions,
  hasPendingPersistedConsoleActionsAhead,
  loadPersistedConsoleActions,
  markPersistedSubmitFailed,
  persistConsoleAction,
  removePersistedConsoleAction,
  retryFailedPersistedConsoleAction,
} from './consoleActionDelivery';
import { useConsoleConnectivity } from './useConsoleConnectivity';

export type ConsoleOfflinePayload = {
  composerDraftBody?: string;
  itemUrl: string;
  projectItemId: string;
  itemNumber: number;
  repo: string;
  nameWithOwner: string;
  isPr: boolean;
  apiPath: string;
  requestBody: Record<string, unknown>;
  id?: string;
};

export type ConsoleOfflineQueuedAction = {
  id: string;
  actionId?: string;
  message: string;
  color: ConsoleToastColor;
  enqueuedAt: number;
  failedReason?: string;
} & ConsoleOfflinePayload;

export type ConsoleUncommittedOutcome =
  | { status: 'undone' }
  | { status: 'held_offline' }
  | { status: 'failed'; cause: unknown };

export type ConsoleQueuedAction = {
  message: string;
  color: ConsoleToastColor;
  commit: (sentStepCount: number) => Promise<void>;
  onCancel?: () => void;
  onUncommitted?: (outcome: ConsoleUncommittedOutcome) => void;
  commitWithActionId?: (
    sentStepCount: number,
    actionId: string,
  ) => Promise<void>;
  advance: () => void;
  revertAdvance?: () => void;
  optimistic?: () => void;
  revertOptimistic?: () => void;
  offline?: ConsoleOfflinePayload[];
  composerDraft?: { projectItemId: string; body: string };
};

const reloadHoldByAction = new WeakMap<ConsoleQueuedAction, () => void>();

const holdReloadFor = (action: ConsoleQueuedAction): void => {
  if (reloadHoldByAction.has(action)) return;
  reloadHoldByAction.set(action, consoleReloadGate.beginBusy());
};

const releaseReloadHoldFor = (action: ConsoleQueuedAction): void => {
  const release = reloadHoldByAction.get(action);
  if (release === undefined) return;
  reloadHoldByAction.delete(action);
  release();
};

export type ConsoleActionQueueOptions = {
  projectCode?: string | null;
  restoreCommentDraft?: (projectItemId: string, body: string) => void;
};

export type ConsolePendingActionView = {
  id: string;
  createdAt: number;
  message: string;
  color: ConsoleToastColor;
};

export type ConsoleActionError = {
  id: string;
  createdAt: number;
  message: string;
  reason: string;
  retry?: () => void;
};

export type ConsoleActionWriteStatus =
  'idle' | 'unconfirmed' | 'succeeded' | 'failed' | 'offline';

export type ConsoleActionWriteState = {
  status: ConsoleActionWriteStatus;
  attempt: number;
};

const OFFLINE_QUEUE_STORAGE_KEY = 'console-offline-action-queue';

const isConsoleOfflineQueuedAction = (
  item: unknown,
): item is ConsoleOfflineQueuedAction => {
  if (typeof item !== 'object' || item === null) return false;
  const a = item as Record<string, unknown>;
  return (
    typeof a.id === 'string' &&
    typeof a.message === 'string' &&
    typeof a.color === 'string' &&
    typeof a.enqueuedAt === 'number' &&
    typeof a.itemUrl === 'string' &&
    typeof a.projectItemId === 'string' &&
    typeof a.itemNumber === 'number' &&
    typeof a.repo === 'string' &&
    typeof a.nameWithOwner === 'string' &&
    typeof a.isPr === 'boolean' &&
    typeof a.apiPath === 'string' &&
    typeof a.requestBody === 'object' &&
    a.requestBody !== null
  );
};

const loadOfflineQueue = (): ConsoleOfflineQueuedAction[] => {
  try {
    const raw = localStorage.getItem(OFFLINE_QUEUE_STORAGE_KEY);
    if (raw === null) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const deliveryIds = new Set(
      loadPersistedConsoleActions().map((action) => action.id),
    );
    return parsed.filter(
      (item) =>
        isConsoleOfflineQueuedAction(item) &&
        !deliveryIds.has((item as ConsoleOfflineQueuedAction).id),
    );
  } catch {
    return [];
  }
};

const saveOfflineQueue = (actions: ConsoleOfflineQueuedAction[]): void => {
  localStorage.setItem(OFFLINE_QUEUE_STORAGE_KEY, JSON.stringify(actions));
};

const removeOfflineQueueAction = (id: string): void => {
  try {
    const raw = localStorage.getItem(OFFLINE_QUEUE_STORAGE_KEY);
    const parsed: unknown = raw === null ? [] : JSON.parse(raw);
    const actions = Array.isArray(parsed) ? parsed : [];
    saveOfflineQueue(
      actions.filter(
        (action) =>
          typeof action !== 'object' ||
          action === null ||
          (action as { id?: unknown }).id !== id,
      ) as ConsoleOfflineQueuedAction[],
    );
  } catch {
    saveOfflineQueue([]);
  }
};

const generateId = (): string => {
  if (
    typeof crypto !== 'undefined' &&
    typeof crypto.randomUUID === 'function'
  ) {
    return crypto.randomUUID();
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
};

export const isNetworkError = (error: unknown): boolean =>
  error instanceof TypeError || error instanceof ConsoleNetworkError;

const notPostedByServer = (cause: unknown): boolean =>
  cause instanceof ConsoleOperationRejectedError &&
  cause.commentPosted === false;

export class ConsoleActionPartiallySentError extends Error {
  readonly sentStepCount: number;
  declare readonly cause: unknown;

  constructor(sentStepCount: number, cause: unknown) {
    super(cause instanceof Error ? cause.message : String(cause));
    this.name = 'ConsoleActionPartiallySentError';
    this.sentStepCount = sentStepCount;
    this.cause = cause;
  }
}

export const isHeldOfflineCommitFailure = (
  cause: unknown,
  sentStepCount: number,
  offlinePayloadCount: number,
): boolean => {
  const isPartiallySent = cause instanceof ConsoleActionPartiallySentError;
  const sentStepCountAfterAttempt = isPartiallySent
    ? cause.sentStepCount
    : sentStepCount;
  const unsentRequestFailure = isPartiallySent ? cause.cause : cause;
  return (
    isNetworkError(unsentRequestFailure) &&
    offlinePayloadCount > sentStepCountAfterAttempt
  );
};

export const consoleActionStepsRun = async (
  steps: ReadonlyArray<() => Promise<void>>,
  sentStepCount = 0,
): Promise<void> => {
  for (
    let stepIndex = sentStepCount;
    stepIndex < steps.length;
    stepIndex += 1
  ) {
    try {
      await steps[stepIndex]();
    } catch (cause: unknown) {
      if (stepIndex === 0) {
        throw cause;
      }
      throw new ConsoleActionPartiallySentError(stepIndex, cause);
    }
  }
};

const errorReason = (error: unknown): string => {
  if (error instanceof Error && error.message.length > 0) {
    return error.message;
  }
  return String(error);
};

const COUNTDOWN_TICK_MS = 100;

export type ConsoleActionQueue = {
  pending: ConsolePendingActionView[];
  error: ConsoleActionError[];
  writeState: ConsoleActionWriteState;
  enqueueSequence: number;
  enqueue: (action: ConsoleQueuedAction) => void;
  showError: (message: string, reason: string) => void;
  undo: (id: string) => void;
  dismiss: (id: string) => void;
  dismissError: (id: string) => void;
  consoleQueuedSubmits: ConsoleOfflineQueuedAction[];
  consoleFailedSubmits: ConsoleOfflineQueuedAction[];
  consoleOnline: boolean;
  consoleLastOnlineAt: string | null;
  consoleNextCheckAt: string | null;
  consoleProbeError: string | null;
  consoleFlushProgress: { sent: number; total: number } | null;
  retryFailedSubmit: (id: string) => void;
  reportNetworkUnavailable: () => void;
  persistFailedSubmit: (submit: ConsoleOfflineQueuedAction) => void;
  discardSubmit: (id: string) => void;
};

type ConsolePendingEntryState = {
  id: string;
  createdAt: number;
  action: ConsoleQueuedAction;
  startedAt: number;
  timer: ReturnType<typeof setInterval> | null;
};

export const useConsoleActionQueue = (
  options: ConsoleActionQueueOptions = {},
): ConsoleActionQueue => {
  const waitingForDrainRef = useRef<
    { action: ConsoleQueuedAction; sentStepCount: number; errorId: string }[]
  >([]);
  const [flushProgress, setFlushProgress] = useState<{
    sent: number;
    total: number;
  } | null>(null);
  const replayRef = useRef<() => void>(() => undefined);
  const connectivity = useConsoleConnectivity({
    onOnline: () => {
      resumeConsoleItemDetailPrefetch();
      replayRef.current();
    },
  });
  const connectivityRef = useRef(connectivity);
  connectivityRef.current = connectivity;
  useEffect(() => {
    setItemDetailPrefetchNetworkFailureHandler(() => {
      connectivity.reportOffline();
    });
    return () => {
      setItemDetailPrefetchNetworkFailureHandler(null);
    };
  }, [connectivity.reportOffline]);
  const projectCodeRef = useRef(options.projectCode);
  const deliveredActionIdsRef = useRef<Set<string>>(new Set());
  const legacyPersistedAtMountRef = useRef(
    (() => {
      const actions = loadOfflineQueue();
      return actions.length === 1
        ? actions.filter(
            (action) =>
              action.actionId === undefined &&
              action.apiPath !== COMMENT_OPERATION_PATH,
          )
        : [];
    })(),
  );
  const [pending, setPending] = useState<ConsolePendingActionView[]>([]);
  const [error, setError] = useState<ConsoleActionError[]>([]);

  const pendingEntriesRef = useRef<Map<string, ConsolePendingEntryState>>(
    new Map(),
  );
  const restoreCommentDraftRef = useRef(options.restoreCommentDraft);
  restoreCommentDraftRef.current = options.restoreCommentDraft;
  const handBackComments = useCallback(
    (payloads: ConsoleOfflinePayload[]): void => {
      for (const payload of payloads) {
        const body = payload.composerDraftBody;
        if (body === undefined || body.trim().length === 0) continue;
        restoreCommentDraftRef.current?.(payload.projectItemId, body);
      }
    },
    [],
  );
  const handBackDefinitiveRejection = useCallback(
    (action: ConsoleOfflineQueuedAction, cause: unknown): boolean => {
      if (action.composerDraftBody === undefined || !notPostedByServer(cause)) {
        return false;
      }
      removePersistedConsoleAction(action.id);
      removeOfflineQueueAction(action.id);
      handBackComments([action]);
      return true;
    },
    [handBackComments],
  );
  const runCommitRef = useRef<
    (
      action: ConsoleQueuedAction,
      sentStepCount: number,
      retryOfErrorId?: string,
      queueDrained?: boolean,
    ) => void
  >(() => {});
  const attemptRef = useRef(0);
  const [writeState, setWriteState] = useState<ConsoleActionWriteState>({
    status: 'idle',
    attempt: 0,
  });
  const [enqueueSequence, setEnqueueSequence] = useState(0);

  const appendError = useCallback(
    (newError: {
      message: string;
      reason: string;
      retry?: () => void;
    }): void => {
      setError((prev) => [
        ...prev,
        { id: generateId(), createdAt: Date.now(), ...newError },
      ]);
    },
    [],
  );

  const [persistedSubmits, setPersistedSubmits] = useState<
    ConsoleOfflineQueuedAction[]
  >(loadPersistedConsoleActions);
  const syncPersistedSubmits = useCallback((): void => {
    setPersistedSubmits(loadPersistedConsoleActions());
  }, []);
  const reportSubmitFailure = useCallback(
    (
      action: ConsoleOfflineQueuedAction,
      cause: unknown,
      kind: PersistentSubmitFailureKind,
    ): void => {
      void kind;
      syncPersistedSubmits();
      appendError({
        message: action.message,
        reason: errorReason(cause),
        retry: () => {
          retryFailedPersistedConsoleAction(action.id);
          syncPersistedSubmits();
          replayRef.current();
        },
      });
    },
    [appendError, syncPersistedSubmits],
  );

  const runCommit = useCallback(
    (
      action: ConsoleQueuedAction,
      sentStepCount: number,
      retryOfErrorId?: string,
      queueDrained = false,
    ): void => {
      const attempt = attemptRef.current + 1;
      holdReloadFor(action);
      attemptRef.current = attempt;
      const errorId = retryOfErrorId ?? generateId();
      const applyError = (newError: {
        message: string;
        reason: string;
        retry?: () => void;
      }): void => {
        setError((prev) => {
          const existingIndex = prev.findIndex((e) => e.id === errorId);
          if (existingIndex === -1) {
            return [
              ...prev,
              { id: errorId, createdAt: Date.now(), ...newError },
            ];
          }
          return prev.map((e, index) =>
            index === existingIndex ? { ...e, ...newError } : e,
          );
        });
      };
      const offlinePayloads = action.offline ?? [];
      const actionHoldOffline = (): void => {
        // The payloads stay persisted from press time. The ordered flush sends
        // them after the console is reachable again.
        syncPersistedSubmits();
        pauseConsoleItemDetailPrefetch();
        connectivity.reportOffline();
        setWriteState({ status: 'offline', attempt });
      };
      if (
        sentStepCount === 0 &&
        offlinePayloads.length > 0 &&
        hasPendingPersistedConsoleActionsAhead(
          offlinePayloads.map((payload) => String(payload.id)),
        )
      ) {
        releaseReloadHoldFor(action);
        action.onUncommitted?.({ status: 'held_offline' });
        setWriteState({ status: 'offline', attempt });
        replayRef.current();
        return;
      }
      if (
        !queueDrained &&
        offlinePayloads.length === 0 &&
        hasPendingPersistedConsoleActions()
      ) {
        void flushPersistedConsoleActions({
          onDelivered: (delivered) => removeOfflineQueueAction(delivered.id),
          onFailed: reportSubmitFailure,
        }).then((outcome) => {
          syncPersistedSubmits();
          if (outcome === 'drained') {
            runCommitRef.current(action, sentStepCount, errorId, true);
            return;
          }
          pauseConsoleItemDetailPrefetch();
          connectivity.reportOffline();
          waitingForDrainRef.current.push({ action, sentStepCount, errorId });
          setWriteState({ status: 'offline', attempt });
        });
        return;
      }
      setWriteState({ status: 'unconfirmed', attempt });
      (action.commitWithActionId === undefined
        ? action.commit(sentStepCount)
        : action.commitWithActionId(
            sentStepCount,
            String(offlinePayloads[0]?.id ?? ''),
          )
      )
        .then(() => {
          releaseReloadHoldFor(action);
          for (const payload of offlinePayloads) {
            const id = payload.id ?? '';
            removePersistedConsoleAction(id);
            removeOfflineQueueAction(id);
          }
          setWriteState({ status: 'succeeded', attempt });
        })
        .catch((cause: unknown) => {
          releaseReloadHoldFor(action);
          const isPartiallySent =
            cause instanceof ConsoleActionPartiallySentError;
          const sentStepCountAfterAttempt = isPartiallySent
            ? cause.sentStepCount
            : sentStepCount;
          const unsentRequestFailure = isPartiallySent ? cause.cause : cause;
          if (
            isHeldOfflineCommitFailure(
              cause,
              sentStepCount,
              offlinePayloads.length,
            )
          ) {
            actionHoldOffline();
            action.onUncommitted?.({ status: 'held_offline' });
          } else {
            const refusedToComposer =
              action.composerDraft !== undefined &&
              sentStepCountAfterAttempt === 0 &&
              notPostedByServer(unsentRequestFailure);
            const ambiguousForRetry =
              action.composerDraft !== undefined && !refusedToComposer;
            const reason = errorReason(unsentRequestFailure);
            const keepsPersistedEntry =
              !ambiguousForRetry &&
              offlinePayloads.some((payload) => payload.id !== undefined);
            if (!ambiguousForRetry) {
              for (const payload of offlinePayloads) {
                if (payload.id !== undefined) {
                  markPersistedSubmitFailed(payload.id, reason);
                  removeOfflineQueueAction(payload.id);
                }
              }
              syncPersistedSubmits();
            }
            if (
              refusedToComposer &&
              action.composerDraft !== undefined &&
              !keepsPersistedEntry
            ) {
              restoreCommentDraftRef.current?.(
                action.composerDraft.projectItemId,
                action.composerDraft.body,
              );
            }
            applyError({
              message: action.message,
              reason,
              retry: refusedToComposer
                ? undefined
                : () =>
                    runCommitRef.current(
                      action,
                      sentStepCountAfterAttempt,
                      errorId,
                    ),
            });
            setWriteState({ status: 'failed', attempt });
          }
        });
    },
    [reportSubmitFailure, syncPersistedSubmits, connectivity.reportOffline],
  );
  runCommitRef.current = runCommit;

  useEffect(() => {
    if (
      projectCodeRef.current === undefined ||
      projectCodeRef.current === options.projectCode
    ) {
      projectCodeRef.current = options.projectCode;
      return;
    }
    projectCodeRef.current = options.projectCode;
    const entries = Array.from(pendingEntriesRef.current.values());
    for (const entry of entries) {
      if (entry.timer !== null) {
        clearInterval(entry.timer);
      }
      pendingEntriesRef.current.delete(entry.id);
      setPending((prev) => prev.filter((pending) => pending.id !== entry.id));
      runCommit(entry.action, 0);
    }
  }, [options.projectCode, runCommit]);

  const commitEntry = useCallback(
    (id: string): void => {
      const entry = pendingEntriesRef.current.get(id);
      if (entry === undefined) return;
      if (entry.timer !== null) {
        clearInterval(entry.timer);
      }
      pendingEntriesRef.current.delete(id);
      setPending((prev) => prev.filter((p) => p.id !== id));
      clearAllCommentExpandedStates();
      runCommit(entry.action, 0);
    },
    [runCommit],
  );

  const undo = useCallback((id: string): void => {
    const entry = pendingEntriesRef.current.get(id);
    if (entry === undefined) return;
    if (entry.timer !== null) {
      clearInterval(entry.timer);
    }
    pendingEntriesRef.current.delete(id);
    setPending((prev) => prev.filter((p) => p.id !== id));
    for (const payload of entry.action.offline ?? []) {
      const payloadId = payload.id ?? '';
      removePersistedConsoleAction(payloadId);
      removeOfflineQueueAction(payloadId);
    }
    releaseReloadHoldFor(entry.action);
    entry.action.revertAdvance?.();
    entry.action.revertOptimistic?.();
    entry.action.onCancel?.();
    entry.action.onUncommitted?.({ status: 'undone' });
  }, []);

  const dismiss = useCallback(
    (id: string): void => {
      commitEntry(id);
    },
    [commitEntry],
  );

  const dismissError = useCallback((id: string): void => {
    setError((prev) => prev.filter((e) => e.id !== id));
  }, []);

  const showError = useCallback(
    (message: string, reason: string): void => {
      appendError({ message, reason });
    },
    [appendError],
  );

  const enqueue = useCallback(
    (action: ConsoleQueuedAction): void => {
      setEnqueueSequence((previous) => previous + 1);
      const id = generateId();
      const createdAt = Date.now();
      const entry: ConsolePendingEntryState = {
        id,
        createdAt,
        action,
        startedAt: createdAt,
        timer: null,
      };
      const persisted = (action.offline ?? []).map((payload) => {
        const persistedId =
          typeof payload.requestBody.actionId === 'string'
            ? payload.requestBody.actionId
            : generateId();
        const descriptor: ConsoleOfflineQueuedAction = {
          id: persistedId,
          actionId: persistedId,
          message: action.message,
          color: action.color,
          enqueuedAt: createdAt,
          ...payload,
        };
        persistConsoleAction(descriptor);
        return descriptor;
      });
      const entryAction =
        persisted.length > 0 ? { ...action, offline: persisted } : action;
      if (persisted.length > 0) {
        saveOfflineQueue([...loadOfflineQueue(), ...persisted]);
      }
      syncPersistedSubmits();
      holdReloadFor(entryAction);
      const entryWithAction = { ...entry, action: entryAction };
      pendingEntriesRef.current.set(id, entryWithAction);
      setPending((prev) => [
        ...prev,
        {
          id,
          createdAt,
          message: action.message,
          color: action.color,
        },
      ]);
      action.advance();
      action.optimistic?.();
      entry.timer = setInterval(() => {
        const elapsed = Date.now() - entry.startedAt;
        if (elapsed >= ACTION_TOAST_DELAY_MS) {
          commitEntry(id);
        }
      }, COUNTDOWN_TICK_MS);
    },
    [commitEntry, syncPersistedSubmits],
  );

  useLayoutEffect(() => {
    const replay = (): void => {
      const legacyHeld = loadOfflineQueue();
      if (legacyHeld.length > 0) {
        for (const held of legacyHeld) persistConsoleAction(held);
        saveOfflineQueue([]);
      }
      const persistedActions = loadPersistedConsoleActions();
      if (
        persistedActions.length === 0 &&
        legacyPersistedAtMountRef.current.length === 1
      ) {
        for (const action of legacyPersistedAtMountRef.current) {
          if (deliveredActionIdsRef.current.has(action.id)) continue;
          deliveredActionIdsRef.current.add(action.id);
          void deliverPersistedConsoleAction(action)
            .then(() => removeOfflineQueueAction(action.id))
            .catch((cause: unknown) => {
              const handedBack = handBackDefinitiveRejection(action, cause);
              appendError({
                message: action.message,
                reason: errorReason(cause),
                retry: handedBack
                  ? undefined
                  : () => {
                      deliveredActionIdsRef.current.delete(action.id);
                      replayRef.current();
                    },
              });
            });
        }
        return;
      }
      const hadPendingSubmits = hasPendingPersistedConsoleActions();
      const pendingAtStart = loadPersistedConsoleActions().filter(
        (submit) => submit.failedReason === undefined,
      ).length;
      if (pendingAtStart > 0) {
        setFlushProgress({ sent: 0, total: pendingAtStart });
      }
      void flushPersistedConsoleActions({
        onDelivered: (action) => {
          removeOfflineQueueAction(action.id);
          setFlushProgress((prev) =>
            prev === null ? null : { sent: prev.sent + 1, total: prev.total },
          );
        },
        onFailed: reportSubmitFailure,
      }).then((outcome) => {
        syncPersistedSubmits();
        setFlushProgress(null);
        if (outcome === 'offline') {
          pauseConsoleItemDetailPrefetch();
          connectivity.reportOffline();
          return;
        }
        const waiting = waitingForDrainRef.current.splice(0);
        for (const entry of waiting) {
          runCommitRef.current(
            entry.action,
            entry.sentStepCount,
            entry.errorId,
            true,
          );
        }
        if (hadPendingSubmits && !connectivityRef.current.isOnline) {
          connectivityRef.current.checkNow();
        }
      });
    };
    replayRef.current = replay;
    replay();
    const deliverPending = (): void => {
      const entries = Array.from(pendingEntriesRef.current.values());
      for (const entry of entries) {
        if (entry.timer !== null) {
          clearInterval(entry.timer);
        }
        pendingEntriesRef.current.delete(entry.id);
        setPending((prev) => prev.filter((pending) => pending.id !== entry.id));
        const offlinePayloads = entry.action.offline ?? [];
        if (offlinePayloads.length > 0) {
          entry.action.onUncommitted?.({ status: 'held_offline' });
          releaseReloadHoldFor(entry.action);
        } else {
          void entry.action
            .commit(0)
            .finally(() => releaseReloadHoldFor(entry.action))
            .catch((cause: unknown) => {
              if (
                entry.action.composerDraft !== undefined &&
                notPostedByServer(cause)
              ) {
                restoreCommentDraftRef.current?.(
                  entry.action.composerDraft.projectItemId,
                  entry.action.composerDraft.body,
                );
              }
              appendError({
                message: entry.action.message,
                reason: errorReason(cause),
              });
            });
        }
      }
      if (hasPendingPersistedConsoleActions()) {
        void flushPersistedConsoleActions({
          keepalive: true,
          onDelivered: (action) => removeOfflineQueueAction(action.id),
          onFailed: reportSubmitFailure,
        }).then((outcome) => {
          if (outcome === 'offline') {
            pauseConsoleItemDetailPrefetch();
            connectivity.reportOffline();
          }
        });
      }
    };
    const onVisibilityChange = (): void => {
      if (document.visibilityState === 'hidden') deliverPending();
    };
    const onWindowOnline = (): void => {
      if (!connectivityRef.current.isOnline) {
        connectivityRef.current.checkNow();
      }
      replayRef.current();
    };
    window.addEventListener('online', onWindowOnline);
    window.addEventListener('pagehide', deliverPending);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      window.removeEventListener('online', onWindowOnline);
      window.removeEventListener('pagehide', deliverPending);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      deliverPending();
    };
  }, [
    appendError,
    handBackDefinitiveRejection,
    reportSubmitFailure,
    syncPersistedSubmits,
    connectivity.reportOffline,
  ]);

  const retryFailedSubmit = useCallback(
    (id: string): void => {
      retryFailedPersistedConsoleAction(id);
      syncPersistedSubmits();
      replayRef.current();
    },
    [syncPersistedSubmits],
  );
  const reportNetworkUnavailable = useCallback((): void => {
    pauseConsoleItemDetailPrefetch();
    connectivity.reportOffline();
    syncPersistedSubmits();
  }, [connectivity.reportOffline, syncPersistedSubmits]);
  const persistFailedSubmit = useCallback(
    (submit: ConsoleOfflineQueuedAction): void => {
      persistConsoleAction(submit);
      syncPersistedSubmits();
    },
    [syncPersistedSubmits],
  );
  const discardSubmit = useCallback(
    (id: string): void => {
      removePersistedConsoleAction(id);
      removeOfflineQueueAction(id);
      syncPersistedSubmits();
    },
    [syncPersistedSubmits],
  );

  return {
    pending,
    error,
    writeState,
    enqueueSequence,
    enqueue,
    showError,
    undo,
    dismiss,
    dismissError,
    consoleQueuedSubmits: persistedSubmits.filter(
      (submit) => submit.failedReason === undefined,
    ),
    consoleFailedSubmits: persistedSubmits.filter(
      (submit) => submit.failedReason !== undefined,
    ),
    consoleOnline: connectivity.isOnline,
    consoleLastOnlineAt: connectivity.lastOnlineAt,
    consoleNextCheckAt: connectivity.nextCheckAt,
    consoleProbeError: connectivity.lastProbeError,
    consoleFlushProgress: flushProgress,
    retryFailedSubmit,
    reportNetworkUnavailable,
    persistFailedSubmit,
    discardSubmit,
  };
};
