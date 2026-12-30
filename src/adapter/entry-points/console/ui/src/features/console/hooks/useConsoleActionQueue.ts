import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import {
  flushClientDiagnostics,
  recordClientDiagnostic,
} from '../lib/clientDiagnostics';
import {
  CONSOLE_ACTION_ACCEPTS_IN_PROGRESS_PATHS,
  ConsoleAttachmentPermanentFailureError,
  ConsoleAttachmentTransientFailureError,
  ConsoleOperationRejectedError,
  CREATE_ISSUE_OPERATION_PATH,
  isNetworkError,
  setElapsedCommentFailureHandler,
  subscribeConsoleActionAccepted,
  subscribeConsoleActionStarted,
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
import { removeDeliveredActionFromErrors } from '../logic/consoleActionErrorsAfterDelivery';
import type { ConsoleStoryWrite } from '../logic/consoleStoryWrite';
import {
  type FailedSubmitAutoRetryState,
  type FailedSubmitAutoRetryTrigger,
  failedSubmitAutoRetryDelayMs,
  isDefinitiveRefusalStatus,
  nextAutoRetryAt,
  recordAutoRetryAttempt,
  resetAutoRetryAttempts,
  selectAutoRetryableSubmits,
} from '../logic/failedSubmitAutoRetry';
import { networkRetryDelayMs } from '../logic/networkRetrySchedule';
import type { PersistentSubmitFailureKind } from '../logic/persistentSubmitQueue';
import type { ConsoleStoryEntry } from '../logic/types';
import {
  actionDiagnosticFields,
  clearUnansweredConsoleActionSend,
  diagnoseOfflinePayloadsHeld,
  flushPersistedConsoleActions,
  hasPendingPersistedConsoleActions,
  hasPendingPersistedConsoleActionsAhead,
  hasUnansweredConsoleActionSend,
  holdPersistedConsoleActions,
  loadPersistedConsoleActions,
  markPersistedSubmitFailed,
  markPersistedSubmitRateLimited,
  notifyConsolePersistedSubmitFailure,
  persistConsoleAction,
  persistConsoleActionAndWait,
  preparePersistedConsoleActionSend,
  queueCountFields,
  releasePersistedConsoleActions,
  removePersistedConsoleAction,
  retryFailedPersistedConsoleAction,
  sendableSubmitsInPressOrder,
  setPersistedSubmitFailureHandler,
  subscribeConsoleActionDelivered,
  subscribeConsoleActionQueueChanged,
  whenConsoleActionQueueHydrated,
} from './consoleActionDelivery';
import { requestBodyHasHeldAttachments } from './heldAttachments';
import { useConsoleConnectivity } from './useConsoleConnectivity';

export type ConsoleOfflinePayload = {
  composerDraftBody?: string;
  itemUrl: string;
  projectItemId: string;
  itemNumber: number;
  itemTitle: string | null;
  repo: string;
  nameWithOwner: string;
  isPr: boolean;
  apiPath: string;
  requestBody: Record<string, unknown>;
  id?: string;
  actionId?: string;
  storyWrite?: ConsoleStoryWrite | null;
  optimisticStory?: ConsoleStoryEntry;
};

export type ConsoleOfflineQueuedAction = {
  id: string;
  actionId?: string;
  message: string;
  color: ConsoleToastColor;
  enqueuedAt: number;
  failedReason?: string;
  sentOnce?: boolean;
  unansweredSendCount?: number;
  predecessorActionId?: string;
  definitiveRefusal?: boolean;
  rateLimited?: boolean;
  retryNotBeforeEpochMs?: number;
  saveFailedMessage?: string;
} & Omit<ConsoleOfflinePayload, 'itemTitle'> & {
    itemTitle?: string | null;
  };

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
  commitActionId?: string;
  allowConcurrentCommit?: boolean;
  persistedSubmitIds?: string[];
  advance: () => void;
  revertAdvance?: () => void;
  optimistic?: () => void;
  revertOptimistic?: () => void;
  offline?: (ConsoleOfflinePayload | ConsoleOfflineQueuedAction)[];
  composerDraft?: { projectItemId: string; body: string };
  onPersisted?: () => void;
  onPersistenceFailed?: (cause: unknown) => void;
  staysOnCurrentProject?: boolean;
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
  actionIds?: string[];
};

export type ConsoleActionWriteStatus =
  'idle' | 'unconfirmed' | 'succeeded' | 'failed' | 'offline';

export type ConsoleActionWriteState = {
  status: ConsoleActionWriteStatus;
  attempt: number;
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
  actionIds: readonly (string | undefined)[] = [],
): Promise<void> => {
  const outcomes: Promise<{ index: number; cause?: unknown }>[] = [];
  for (
    let stepIndex = sentStepCount;
    stepIndex < steps.length;
    stepIndex += 1
  ) {
    let actionId: string | null = actionIds[stepIndex] ?? null;
    let accept: () => void = () => undefined;
    const accepted = new Promise<void>((resolve) => {
      accept = resolve;
    });
    const stopStarted = subscribeConsoleActionStarted((id) => {
      if (actionId === null) actionId = id;
    });
    const stopAccepted = subscribeConsoleActionAccepted((id) => {
      if (id === actionId) accept();
    });
    let step: Promise<void>;
    try {
      step = steps[stepIndex]();
    } catch (cause) {
      step = Promise.reject(cause);
    } finally {
      stopStarted();
    }
    const outcome = step.then(
      () => ({ index: stepIndex }),
      (cause: unknown) => ({ index: stepIndex, cause }),
    );
    outcomes.push(outcome);
    const result = await Promise.race([outcome, accepted.then(() => null)]);
    stopAccepted();
    if (result !== null && 'cause' in result) break;
  }
  const failed = (await Promise.all(outcomes)).find(
    (result) => 'cause' in result,
  );
  if (failed !== undefined) {
    if (failed.index === 0) throw failed.cause;
    throw new ConsoleActionPartiallySentError(failed.index, failed.cause);
  }
};

const isSilentTransientAttachmentFailure = (cause: unknown): boolean =>
  cause instanceof ConsoleAttachmentTransientFailureError &&
  !cause.hasPermanentFailure;

const errorReason = (error: unknown): string => {
  if (error instanceof Error && error.message.length > 0) {
    return error.message;
  }
  return String(error);
};

const rateLimitedSubmitIds = (): Set<string> =>
  new Set(
    loadPersistedConsoleActions()
      .filter((submit) => submit.rateLimited === true)
      .map((submit) => submit.id),
  );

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
  consoleActionQueueHydrated: boolean;
  consoleOnline: boolean;
  consoleNextCheckAt: string | null;
  consoleProbeError: string | null;
  consoleFlushProgress: ConsoleFlushProgress | null;
  retryFailedSubmit: (id: string) => void;
  retryAllFailedSubmits: () => void;
  reportNetworkUnavailable: () => void;
  persistFailedSubmit: (submit: ConsoleOfflineQueuedAction) => void;
  discardSubmit: (id: string) => void;
};

export type ConsoleFlushProgress = {
  sent: number;
  total: number;
  kind: 'reconnected' | 'previousLoad';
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
  const [flushProgress, setFlushProgress] =
    useState<ConsoleFlushProgress | null>(null);
  const [pageLoadedAt] = useState(() => Date.now());
  const offlineJudgedRef = useRef(false);
  const reconnectedAtRef = useRef<number | null>(null);
  const replayRef = useRef<() => void>(() => undefined);
  const autoRetryRef = useRef<(trigger: FailedSubmitAutoRetryTrigger) => void>(
    () => undefined,
  );
  const autoRetryStateRef = useRef<FailedSubmitAutoRetryState>(new Map());
  const autoRetriedActionIdsRef = useRef<Set<string>>(new Set());
  const autoRetryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pageLoadAutoRetryRequestedRef = useRef(false);
  const [persistedSubmits, setPersistedSubmits] = useState<
    ConsoleOfflineQueuedAction[]
  >(loadPersistedConsoleActions);
  const persistedSubmitsRef = useRef(persistedSubmits);
  const connectivity = useConsoleConnectivity({
    hasUnsentActions: () =>
      persistedSubmitsRef.current.some(
        (submit) => submit.failedReason === undefined,
      ),
    onOnline: () => {
      if (offlineJudgedRef.current) {
        offlineJudgedRef.current = false;
        reconnectedAtRef.current = Date.now();
      }
      resumeConsoleItemDetailPrefetch();
      replayRef.current();
      resetAutoRetryAttempts(autoRetryStateRef.current, rateLimitedSubmitIds());
      autoRetryRef.current('online');
      void flushClientDiagnostics();
    },
  });
  const connectivityRef = useRef(connectivity);
  connectivityRef.current = connectivity;
  useEffect(() => {
    if (!connectivity.isOnline) offlineJudgedRef.current = true;
  }, [connectivity.isOnline]);
  const networkRetryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
    null,
  );
  const networkRetryFailuresRef = useRef(0);
  const scheduleNetworkRetry = useCallback((): void => {
    if (networkRetryTimerRef.current !== null) return;
    const delayMs = networkRetryDelayMs(networkRetryFailuresRef.current);
    networkRetryFailuresRef.current += 1;
    networkRetryTimerRef.current = setTimeout(() => {
      networkRetryTimerRef.current = null;
      resumeConsoleItemDetailPrefetch();
      replayRef.current();
    }, delayMs);
  }, []);
  const reportNetworkFailure = useCallback((): void => {
    void connectivity.reportNetworkFailure().then((reachable) => {
      if (reachable) scheduleNetworkRetry();
    });
  }, [connectivity.reportNetworkFailure, scheduleNetworkRetry]);
  useEffect(() => {
    setItemDetailPrefetchNetworkFailureHandler(() => {
      reportNetworkFailure();
    });
    return () => {
      setItemDetailPrefetchNetworkFailureHandler(null);
    };
  }, [reportNetworkFailure]);
  useEffect(() => {
    return () => {
      if (networkRetryTimerRef.current !== null) {
        clearTimeout(networkRetryTimerRef.current);
        networkRetryTimerRef.current = null;
      }
      if (autoRetryTimerRef.current !== null) {
        clearTimeout(autoRetryTimerRef.current);
        autoRetryTimerRef.current = null;
      }
    };
  }, []);
  const [pending, setPending] = useState<ConsolePendingActionView[]>([]);
  const [error, setError] = useState<ConsoleActionError[]>([]);

  const pendingEntriesRef = useRef<Map<string, ConsolePendingEntryState>>(
    new Map(),
  );
  const persistedActionFailureHandlersRef = useRef(
    new Map<
      string,
      {
        action: ConsoleQueuedAction;
        payloadIds: string[];
        notified: boolean;
      }
    >(),
  );
  const clearPersistedActionFailureHandler = useCallback(
    (action: ConsoleQueuedAction): void => {
      for (const payload of action.offline ?? []) {
        if (payload.id !== undefined) {
          persistedActionFailureHandlersRef.current.delete(payload.id);
        }
      }
    },
    [],
  );
  const undoneEntryIdsRef = useRef<Set<string>>(new Set());
  const restoreCommentDraftRef = useRef(options.restoreCommentDraft);
  restoreCommentDraftRef.current = options.restoreCommentDraft;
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
  const [consoleActionQueueHydrated, setConsoleActionQueueHydrated] =
    useState(false);

  const appendError = useCallback(
    (newError: {
      message: string;
      reason: string;
      retry?: () => void;
      actionIds?: string[];
    }): void => {
      setError((prev) => [
        ...prev,
        { id: generateId(), createdAt: Date.now(), ...newError },
      ]);
    },
    [],
  );

  const syncPersistedSubmits = useCallback((): void => {
    const submits = loadPersistedConsoleActions();
    const hadUnsentActions = persistedSubmitsRef.current.some(
      (submit) => submit.failedReason === undefined,
    );
    const hasUnsentActions = submits.some(
      (submit) => submit.failedReason === undefined,
    );
    persistedSubmitsRef.current = submits;
    setPersistedSubmits(submits);
    if (
      !connectivityRef.current.isOnline &&
      !hadUnsentActions &&
      hasUnsentActions
    ) {
      connectivityRef.current.checkNow();
    }
  }, []);
  const recordRateLimitedFailure = useCallback(
    (id: string, cause: unknown): void => {
      if (
        !(cause instanceof ConsoleAttachmentTransientFailureError) ||
        !cause.rateLimited
      ) {
        return;
      }
      markPersistedSubmitRateLimited(
        id,
        cause.retryNotBeforeEpochMs ??
          Date.now() +
            failedSubmitAutoRetryDelayMs(
              autoRetryStateRef.current.get(id)?.attempts ?? 0,
            ),
      );
    },
    [],
  );
  const reportSubmitFailure = useCallback(
    (
      action: ConsoleOfflineQueuedAction,
      cause: unknown,
      kind: PersistentSubmitFailureKind,
    ): void => {
      if (kind === 'network') {
        syncPersistedSubmits();
        return;
      }
      notifyConsolePersistedSubmitFailure(action, cause);
      const failureHandler = persistedActionFailureHandlersRef.current.get(
        action.id,
      );
      if (failureHandler !== undefined && !failureHandler.notified) {
        failureHandler.notified = true;
        for (const payloadId of failureHandler.payloadIds) {
          persistedActionFailureHandlersRef.current.delete(payloadId);
        }
        failureHandler.action.revertOptimistic?.();
        failureHandler.action.onUncommitted?.({ status: 'failed', cause });
      }
      recordRateLimitedFailure(action.id, cause);
      syncPersistedSubmits();
      if (isSilentTransientAttachmentFailure(cause)) return;
      if (
        autoRetriedActionIdsRef.current.has(action.id) &&
        !(
          cause instanceof ConsoleAttachmentPermanentFailureError ||
          (cause instanceof ConsoleAttachmentTransientFailureError &&
            cause.hasPermanentFailure) ||
          (cause instanceof ConsoleOperationRejectedError &&
            isDefinitiveRefusalStatus(cause.httpStatus))
        )
      ) {
        return;
      }
      appendError({
        message: action.message,
        reason: errorReason(cause),
        actionIds: [action.id],
        retry: () => {
          retryFailedPersistedConsoleAction(action.id);
          syncPersistedSubmits();
          replayRef.current();
        },
      });
    },
    [appendError, recordRateLimitedFailure, syncPersistedSubmits],
  );

  useEffect(
    () =>
      subscribeConsoleActionDelivered((delivered) => {
        const failureHandler = persistedActionFailureHandlersRef.current.get(
          delivered.id,
        );
        if (failureHandler !== undefined) {
          clearPersistedActionFailureHandler(failureHandler.action);
        }
        setError((prev) => removeDeliveredActionFromErrors(prev, delivered.id));
      }),
    [clearPersistedActionFailureHandler],
  );

  useEffect(
    () => subscribeConsoleActionQueueChanged(syncPersistedSubmits),
    [syncPersistedSubmits],
  );

  useEffect(() => {
    setElapsedCommentFailureHandler(() => {
      appendError({
        message: 'Elapsed time comment was not posted',
        reason: 'The server will retry automatically.',
        retry: undefined,
      });
    });
    return () => {
      setElapsedCommentFailureHandler(null);
    };
  }, [appendError]);
  useEffect(() => {
    setPersistedSubmitFailureHandler((action, cause) => {
      appendError({
        message: action.saveFailedMessage ?? action.message,
        reason: `Could not save to this browser: ${errorReason(cause)}`,
      });
    });
    return () => {
      setPersistedSubmitFailureHandler(null);
    };
  }, [appendError]);
  useEffect(() => {
    whenConsoleActionQueueHydrated().then(
      () => {
        syncPersistedSubmits();
        setConsoleActionQueueHydrated(true);
      },
      (cause: unknown) => {
        setConsoleActionQueueHydrated(true);
        appendError({
          message: 'Saved submits could not be loaded',
          reason: errorReason(cause),
        });
      },
    );
  }, [appendError, syncPersistedSubmits]);

  const activeCommitIdsRef = useRef(new Set<string>());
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
      const failedActionIds = (action.offline ?? []).flatMap((payload) =>
        payload.id === undefined ? [] : [payload.id],
      );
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
              {
                id: errorId,
                createdAt: Date.now(),
                ...newError,
                actionIds: failedActionIds,
              },
            ];
          }
          return prev.map((e, index) =>
            index === existingIndex
              ? { ...e, ...newError, actionIds: failedActionIds }
              : e,
          );
        });
      };
      const offlinePayloads = (action.offline ?? []) as ConsoleOfflinePayload[];
      const actionHoldOffline = (failedId: string | undefined): void => {
        diagnoseOfflinePayloadsHeld(offlinePayloads);
        releasePersistedConsoleActions(
          offlinePayloads.map((payload) => String(payload.id)),
        );
        syncPersistedSubmits();
        pauseConsoleItemDetailPrefetch();
        void connectivity.reportNetworkFailure().then((reachable) => {
          if (reachable) {
            if (
              loadPersistedConsoleActions().some(
                (submit) =>
                  submit.id === failedId &&
                  hasUnansweredConsoleActionSend(submit),
              )
            )
              replayRef.current();
            else scheduleNetworkRetry();
            setWriteState({ status: 'unconfirmed', attempt });
            return;
          }
          setWriteState({ status: 'offline', attempt });
        });
      };
      if (
        sentStepCount === 0 &&
        offlinePayloads.length > 0 &&
        action.allowConcurrentCommit !== true &&
        hasPendingPersistedConsoleActionsAhead(
          offlinePayloads.map((payload) => String(payload.id)),
        )
      ) {
        releaseReloadHoldFor(action);
        releasePersistedConsoleActions(
          offlinePayloads.map((payload) => String(payload.id)),
        );
        setWriteState({ status: 'unconfirmed', attempt });
        replayRef.current();
        return;
      }
      if (
        !queueDrained &&
        offlinePayloads.length === 0 &&
        hasPendingPersistedConsoleActions()
      ) {
        void flushPersistedConsoleActions({
          onFailed: reportSubmitFailure,
        }).then((outcome) => {
          syncPersistedSubmits();
          if (outcome === 'drained') {
            runCommitRef.current(action, sentStepCount, errorId, true);
            return;
          }
          pauseConsoleItemDetailPrefetch();
          waitingForDrainRef.current.push({ action, sentStepCount, errorId });
          void connectivity.reportNetworkFailure().then((reachable) => {
            if (reachable) {
              scheduleNetworkRetry();
              return;
            }
            setWriteState({ status: 'offline', attempt });
          });
        });
        return;
      }
      setWriteState({ status: 'unconfirmed', attempt });
      const activeCommitIds = activeCommitIdsRef.current;
      const commitIds = [
        ...failedActionIds,
        ...(action.persistedSubmitIds ?? []),
      ];
      for (const id of commitIds) activeCommitIds.add(id);
      holdPersistedConsoleActions(commitIds);
      const commitAttempt = (): Promise<void> =>
        action.commitWithActionId === undefined
          ? action.commit(sentStepCount)
          : action.commitWithActionId(
              sentStepCount,
              action.commitActionId ?? String(offlinePayloads[0]?.id ?? ''),
            );
      const payload = offlinePayloads[sentStepCount];
      const preparedSend =
        offlinePayloads.length === 1 &&
        payload?.id !== undefined &&
        payload.apiPath !== CREATE_ISSUE_OPERATION_PATH &&
        !requestBodyHasHeldAttachments(payload.requestBody) &&
        (CONSOLE_ACTION_ACCEPTS_IN_PROGRESS_PATHS.has(payload.apiPath) ||
          payload.apiPath === '/api/issuebody')
          ? preparePersistedConsoleActionSend(payload.id)
          : undefined;
      (preparedSend === undefined
        ? commitAttempt()
        : preparedSend.then(commitAttempt)
      )
        .then(() => {
          setError((prev) => prev.filter((error) => error.id !== errorId));
          releaseReloadHoldFor(action);
          const persistedSubmitIds = new Set([
            ...offlinePayloads.flatMap((payload) =>
              payload.id === undefined ? [] : [payload.id],
            ),
            ...(action.persistedSubmitIds ?? []),
          ]);
          for (const id of persistedSubmitIds) {
            removePersistedConsoleAction(id, 'delivered');
          }
          clearPersistedActionFailureHandler(action);
          setWriteState({ status: 'succeeded', attempt });
          if (offlinePayloads.length > 0) {
            replayRef.current();
          }
        })
        .catch((cause: unknown) => {
          releaseReloadHoldFor(action);
          releasePersistedConsoleActions(
            offlinePayloads.map((payload) => String(payload.id)),
          );
          const isPartiallySent =
            cause instanceof ConsoleActionPartiallySentError;
          const sentStepCountAfterAttempt = isPartiallySent
            ? cause.sentStepCount
            : sentStepCount;
          const unsentRequestFailure = isPartiallySent ? cause.cause : cause;
          const failedPayloadIndex = Math.min(
            sentStepCountAfterAttempt,
            Math.max(0, offlinePayloads.length - 1),
          );
          if (isPartiallySent) {
            for (const payload of offlinePayloads.slice(
              sentStepCount,
              failedPayloadIndex,
            )) {
              if (payload.id !== undefined)
                removePersistedConsoleAction(payload.id, 'delivered');
            }
          }
          if (
            isHeldOfflineCommitFailure(
              cause,
              sentStepCount,
              offlinePayloads.length,
            )
          ) {
            actionHoldOffline(offlinePayloads[sentStepCountAfterAttempt]?.id);
            action.onUncommitted?.({ status: 'held_offline' });
          } else {
            clearPersistedActionFailureHandler(action);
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
            for (const payload of offlinePayloads.slice(failedPayloadIndex)) {
              if (payload.id !== undefined) {
                clearUnansweredConsoleActionSend(payload.id);
                markPersistedSubmitFailed(payload.id, reason);
                recordRateLimitedFailure(payload.id, unsentRequestFailure);
              }
            }
            syncPersistedSubmits();
            if (offlinePayloads.length > 0 && !ambiguousForRetry) {
              replayRef.current();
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
            setError((prev) =>
              prev.filter(
                (error) =>
                  !(
                    error.message === action.message &&
                    error.reason.startsWith('Could not save to this browser:')
                  ),
              ),
            );
            if (!(
              isSilentTransientAttachmentFailure(unsentRequestFailure) &&
              keepsPersistedEntry
            )) {
              applyError({
                message: action.message,
                reason,
                retry: refusedToComposer
                  ? undefined
                  : () => {
                      const retryIds =
                        failedActionIds.slice(failedPayloadIndex);
                      holdPersistedConsoleActions(retryIds);
                      for (const id of retryIds)
                        retryFailedPersistedConsoleAction(id);
                      runCommitRef.current(
                        action,
                        sentStepCountAfterAttempt,
                        errorId,
                      );
                    },
              });
            }
            setWriteState({ status: 'failed', attempt });
          }
        })
        .finally(() => {
          for (const id of commitIds) activeCommitIds.delete(id);
          if (action.persistedSubmitIds !== undefined) {
            releasePersistedConsoleActions(action.persistedSubmitIds);
            if (hasPendingPersistedConsoleActions()) replayRef.current();
          }
        });
    },
    [
      clearPersistedActionFailureHandler,
      recordRateLimitedFailure,
      reportSubmitFailure,
      syncPersistedSubmits,
      connectivity.reportNetworkFailure,
      scheduleNetworkRetry,
    ],
  );
  runCommitRef.current = runCommit;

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

  const undo = useCallback(
    (id: string): void => {
      const entry = pendingEntriesRef.current.get(id);
      if (entry === undefined) return;
      if (entry.timer !== null) {
        clearInterval(entry.timer);
      }
      pendingEntriesRef.current.delete(id);
      undoneEntryIdsRef.current.add(id);
      setPending((prev) => prev.filter((p) => p.id !== id));
      for (const payload of entry.action.offline ?? []) {
        const payloadId = payload.id ?? '';
        removePersistedConsoleAction(payloadId, 'undone');
      }
      clearPersistedActionFailureHandler(entry.action);
      releasePersistedConsoleActions(
        (entry.action.offline ?? []).map((payload) => String(payload.id)),
      );
      if ((entry.action.offline ?? []).length > 0) {
        replayRef.current();
      }
      releaseReloadHoldFor(entry.action);
      entry.action.revertAdvance?.();
      entry.action.revertOptimistic?.();
      entry.action.onCancel?.();
      entry.action.onUncommitted?.({ status: 'undone' });
    },
    [clearPersistedActionFailureHandler],
  );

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
      if (action.staysOnCurrentProject !== true) {
        setEnqueueSequence((previous) => previous + 1);
      }
      const id = generateId();
      const createdAt = Date.now();
      const entry: ConsolePendingEntryState = {
        id,
        createdAt,
        action,
        startedAt: createdAt,
        timer: null,
      };
      const persisted: ConsoleOfflineQueuedAction[] = [];
      for (const payload of action.offline ?? []) {
        const persistedId =
          payload.actionId ??
          payload.id ??
          (typeof payload.requestBody.actionId === 'string'
            ? payload.requestBody.actionId
            : generateId());
        const predecessorActionId = persisted.at(-1)?.id;
        const isQueuedAction = 'enqueuedAt' in payload;
        const descriptor: ConsoleOfflineQueuedAction = {
          message: action.message,
          color: action.color,
          enqueuedAt: createdAt,
          ...payload,
          id: persistedId,
          actionId: persistedId,
          ...(connectivityRef.current.isOnline ? {} : { sentOnce: false }),
          ...(predecessorActionId !== undefined && !isQueuedAction
            ? { predecessorActionId }
            : {}),
          requestBody: {
            ...payload.requestBody,
            ...(predecessorActionId !== undefined && isQueuedAction
              ? { afterActionId: predecessorActionId }
              : {}),
            ...(action.commitWithActionId !== undefined ||
            typeof payload.requestBody.actionId === 'string'
              ? {
                  actionId: persistedId,
                  ...(CONSOLE_ACTION_ACCEPTS_IN_PROGRESS_PATHS.has(
                    payload.apiPath,
                  )
                    ? { acceptsInProgress: true }
                    : {}),
                }
              : {}),
          },
        };
        persisted.push(descriptor);
      }
      const entryAction: ConsoleQueuedAction =
        persisted.length > 0
          ? { ...action, offline: persisted as ConsoleOfflinePayload[] }
          : action;
      if (persisted.length > 0) {
        const payloadIds = persisted.map((submit) => submit.id);
        const failureHandler = {
          action: entryAction,
          payloadIds,
          notified: false,
        };
        for (const payloadId of payloadIds) {
          persistedActionFailureHandlersRef.current.set(
            payloadId,
            failureHandler,
          );
        }
      }
      holdPersistedConsoleActions(persisted.map((submit) => submit.id));
      const persistence = Promise.all(
        persisted.map((submit) =>
          persistConsoleActionAndWait(submit, 'queued_action'),
        ),
      );
      let persistenceSettled = persisted.length === 0;
      let persistenceFailed = false;
      if (persisted.length === 0) {
        syncPersistedSubmits();
      } else {
        void persistence.then(syncPersistedSubmits, syncPersistedSubmits);
      }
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
      if (persisted.length === 0) {
        action.advance();
        action.optimistic?.();
      } else {
        void persistence.then(
          () => {
            persistenceSettled = true;
            action.onPersisted?.();
            if (undoneEntryIdsRef.current.delete(id)) return;
            action.advance();
            action.optimistic?.();
            if (Date.now() - entry.startedAt >= ACTION_TOAST_DELAY_MS) {
              commitEntry(id);
            }
          },
          (persistenceCause: unknown) => {
            persistenceSettled = true;
            persistenceFailed = true;
            if (action.onPersistenceFailed !== undefined) {
              for (const submit of persisted) {
                removePersistedConsoleAction(submit.id, 'unspecified');
              }
              pendingEntriesRef.current.delete(id);
              setPending((prev) => prev.filter((p) => p.id !== id));
              clearPersistedActionFailureHandler(entryAction);
              releaseReloadHoldFor(entryAction);
              action.revertAdvance?.();
              action.revertOptimistic?.();
              action.onPersistenceFailed(persistenceCause);
              action.onUncommitted?.({
                status: 'failed',
                cause: persistenceCause,
              });
              return;
            }
            releaseReloadHoldFor(entryAction);
            const directEntryAction: ConsoleQueuedAction = {
              ...action,
              offline: undefined,
              commitActionId: persisted[0]?.id,
              persistedSubmitIds: persisted.map((submit) => submit.id),
            };
            const currentEntry = pendingEntriesRef.current.get(id);
            if (currentEntry !== undefined) {
              pendingEntriesRef.current.set(id, {
                ...currentEntry,
                action: directEntryAction,
              });
            }
            if (undoneEntryIdsRef.current.delete(id)) return;
            action.advance();
            action.optimistic?.();
            commitEntry(id);
          },
        );
      }
      entry.timer = setInterval(() => {
        const elapsed = Date.now() - entry.startedAt;
        if (
          elapsed >= ACTION_TOAST_DELAY_MS &&
          persistenceSettled &&
          !persistenceFailed
        ) {
          commitEntry(id);
        }
      }, COUNTDOWN_TICK_MS);
    },
    [clearPersistedActionFailureHandler, commitEntry, syncPersistedSubmits],
  );

  useLayoutEffect(() => {
    const replay = (): void => {
      const hadPendingSubmits = hasPendingPersistedConsoleActions();
      const sendableAtStart = sendableSubmitsInPressOrder().filter(
        (submit) => submit.failedReason === undefined,
      );
      const reconnectedAt = reconnectedAtRef.current;
      const progressKind: ConsoleFlushProgress['kind'] | null =
        reconnectedAt !== null &&
        sendableAtStart.every((submit) => submit.enqueuedAt < reconnectedAt)
          ? 'reconnected'
          : sendableAtStart.some((submit) => submit.enqueuedAt < pageLoadedAt)
            ? 'previousLoad'
            : null;
      if (progressKind !== null && sendableAtStart.length > 0) {
        setFlushProgress({
          sent: 0,
          total: sendableAtStart.length,
          kind: progressKind,
        });
      }
      void flushPersistedConsoleActions({
        onDelivered: () => {
          setFlushProgress((prev) =>
            prev === null ? null : { ...prev, sent: prev.sent + 1 },
          );
          setWriteState({ status: 'succeeded', attempt: attemptRef.current });
        },
        onFailed: reportSubmitFailure,
      }).then((outcome) => {
        syncPersistedSubmits();
        setFlushProgress(null);
        scheduleFailedSubmitAutoRetry();
        if (outcome === 'offline') {
          reconnectedAtRef.current = null;
          pauseConsoleItemDetailPrefetch();
          reportNetworkFailure();
          return;
        }
        reconnectedAtRef.current = null;
        networkRetryFailuresRef.current = 0;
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
    const scheduleFailedSubmitAutoRetry = (): void => {
      if (autoRetryTimerRef.current !== null) {
        clearTimeout(autoRetryTimerRef.current);
        autoRetryTimerRef.current = null;
      }
      const now = Date.now();
      const dueAt = nextAutoRetryAt(
        loadPersistedConsoleActions(),
        autoRetryStateRef.current,
        now,
      );
      if (dueAt === null) return;
      autoRetryTimerRef.current = setTimeout(
        () => {
          autoRetryTimerRef.current = null;
          autoRetryRef.current('backoff');
        },
        Math.max(0, dueAt - now),
      );
    };
    const autoRetryFailedSubmits = (
      trigger: FailedSubmitAutoRetryTrigger,
    ): void => {
      const now = Date.now();
      const due = selectAutoRetryableSubmits(
        loadPersistedConsoleActions(),
        autoRetryStateRef.current,
        now,
        trigger,
      );
      if (due.length === 0) {
        scheduleFailedSubmitAutoRetry();
        return;
      }
      for (const submit of due) {
        autoRetriedActionIdsRef.current.add(submit.id);
        const attempt = recordAutoRetryAttempt(
          autoRetryStateRef.current,
          submit.id,
          now,
        );
        recordClientDiagnostic({
          type: 'submit_auto_retried',
          reason: `${trigger}#${attempt}`,
          ...actionDiagnosticFields(submit),
          ...queueCountFields(loadPersistedConsoleActions()),
        });
        retryFailedPersistedConsoleAction(submit.id);
      }
      syncPersistedSubmits();
      replay();
    };
    replayRef.current = replay;
    autoRetryRef.current = autoRetryFailedSubmits;
    replay();
    if (!pageLoadAutoRetryRequestedRef.current) {
      pageLoadAutoRetryRequestedRef.current = true;
      void whenConsoleActionQueueHydrated().then(() => {
        autoRetryRef.current('page_load');
      });
    }
    void flushClientDiagnostics();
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
          releasePersistedConsoleActions(
            offlinePayloads.map((payload) => String(payload.id)),
          );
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
          onFailed: reportSubmitFailure,
        }).then((outcome) => {
          if (outcome === 'offline') {
            pauseConsoleItemDetailPrefetch();
            reportNetworkFailure();
          }
        });
      }
    };
    const onVisibilityChange = (): void => {
      if (document.visibilityState === 'hidden') deliverPending();
      if (document.visibilityState === 'visible') {
        resetAutoRetryAttempts(
          autoRetryStateRef.current,
          rateLimitedSubmitIds(),
        );
        autoRetryRef.current('visible');
      }
    };
    const onWindowOnline = (): void => {
      const online = connectivityRef.current.isOnline;
      if (!online) connectivityRef.current.checkNow();
      if (
        online ||
        !sendableSubmitsInPressOrder().some(
          (submit) =>
            hasUnansweredConsoleActionSend(submit) &&
            submit.failedReason === undefined,
        )
      )
        replayRef.current();
      resetAutoRetryAttempts(autoRetryStateRef.current, rateLimitedSubmitIds());
      autoRetryRef.current('online');
      void flushClientDiagnostics();
    };
    const stopAccepted = subscribeConsoleActionAccepted(() => {
      if (hasPendingPersistedConsoleActions()) replay();
    });
    window.addEventListener('online', onWindowOnline);
    window.addEventListener('pagehide', deliverPending);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      stopAccepted();
      window.removeEventListener('online', onWindowOnline);
      window.removeEventListener('pagehide', deliverPending);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      deliverPending();
      releasePersistedConsoleActions(
        loadPersistedConsoleActions()
          .filter(
            (submit) =>
              hasUnansweredConsoleActionSend(submit) &&
              activeCommitIdsRef.current.has(submit.id),
          )
          .map((submit) => submit.id),
      );
    };
  }, [
    appendError,
    pageLoadedAt,
    reportSubmitFailure,
    syncPersistedSubmits,
    reportNetworkFailure,
  ]);

  const retryFailedSubmit = useCallback(
    (id: string): void => {
      retryFailedPersistedConsoleAction(id);
      syncPersistedSubmits();
      replayRef.current();
    },
    [syncPersistedSubmits],
  );
  const retryAllFailedSubmits = useCallback((): void => {
    for (const submit of loadPersistedConsoleActions()) {
      if (submit.failedReason === undefined) continue;
      autoRetryStateRef.current.delete(submit.id);
      retryFailedPersistedConsoleAction(submit.id);
    }
    syncPersistedSubmits();
    replayRef.current();
  }, [syncPersistedSubmits]);
  const reportNetworkUnavailable = useCallback((): void => {
    pauseConsoleItemDetailPrefetch();
    void connectivity.reportNetworkFailure().then((reachable) => {
      if (!reachable) return;
      const hasUnansweredPersistedSubmit = loadPersistedConsoleActions().some(
        (submit) =>
          submit.failedReason === undefined &&
          hasUnansweredConsoleActionSend(submit),
      );
      if (hasUnansweredPersistedSubmit) {
        replayRef.current();
        return;
      }
      scheduleNetworkRetry();
    });
    syncPersistedSubmits();
  }, [
    connectivity.reportNetworkFailure,
    scheduleNetworkRetry,
    syncPersistedSubmits,
  ]);
  const persistFailedSubmit = useCallback(
    (submit: ConsoleOfflineQueuedAction): void => {
      persistConsoleAction(submit, 'failed_submit');
      syncPersistedSubmits();
    },
    [syncPersistedSubmits],
  );
  const discardSubmit = useCallback(
    (id: string): void => {
      removePersistedConsoleAction(id, 'discarded');
      syncPersistedSubmits();
      replayRef.current();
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
    consoleActionQueueHydrated,
    consoleOnline: connectivity.isOnline,
    consoleNextCheckAt: connectivity.nextCheckAt,
    consoleProbeError: connectivity.lastProbeError,
    consoleFlushProgress: flushProgress,
    retryFailedSubmit,
    retryAllFailedSubmits,
    reportNetworkUnavailable,
    persistFailedSubmit,
    discardSubmit,
  };
};
