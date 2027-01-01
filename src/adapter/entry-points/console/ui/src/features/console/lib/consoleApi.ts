import { CONSOLE_ACTION_ACCEPTS_IN_PROGRESS_PATHS } from '../../../../../consoleActionAcceptsInProgressPaths';
import type { TimerSettings } from '../logic/timerSettings';
import type {
  ConsoleChangedFile,
  ConsoleColor,
  ConsoleComment,
  ConsoleCommit,
  ConsoleCrossReference,
  ConsoleCrossReferenceSource,
  ConsoleFieldOption,
  ConsoleIssueState,
  ConsoleMergeableStatus,
  ConsolePullRequestStatus,
  ConsoleRelatedPullRequest,
  ConsoleStoryEntry,
} from '../logic/types';
import {
  CONSOLE_SOCKET_HEDGE_DELAY_MS,
  CONSOLE_STATUS_FETCH_TIMEOUT_MS,
  createStatusSocketFallback,
  resolveBeforeDeadline,
  sendConsoleOperationOverStaggeredSockets,
  startConsoleActionRetry,
  stopConsoleActionRetry,
} from './consoleOperationSocket';
import { sharedConsoleRequestPriorityGate } from './consoleRequestPriorityGate';
import { CONSOLE_DETAIL_READ_TIMEOUT_MS } from './consoleTimings';
import { readConsoleServerVersion } from './consoleVersionSkew';
import { assertNoUnfinishedUploadPlaceholder } from './pendingUploads';
import type { ResourceLocalCopy } from './resourceCache';

export { CONSOLE_ACTION_ACCEPTS_IN_PROGRESS_PATHS };

export const SUBMIT_REQUEST_TIMEOUT_MS = 15_000;
export const SUBMIT_HEDGE_DELAY_MS = 2_000;

type ConsoleActionAcceptedListener = (actionId: string) => void;
const consoleActionAcceptedListeners = new Set<ConsoleActionAcceptedListener>();
const acceptedConsoleActionIds = new Set<string>();
const consoleActionPredecessors = new Map<string, string>();
const consoleActionPressedAts = new Map<string, string>();

export const setConsoleActionPredecessor = (
  actionId: string,
  predecessorActionId: string,
): void => {
  consoleActionPredecessors.set(actionId, predecessorActionId);
};

export const setConsoleActionPressedAt = (
  actionId: string,
  pressedAt: string,
): void => {
  consoleActionPressedAts.set(actionId, pressedAt);
};

const withRegisteredPressedAt = (
  requestBody: Record<string, unknown>,
): Record<string, unknown> => {
  if (
    typeof requestBody.actionId !== 'string' ||
    requestBody.pressedAt !== undefined
  ) {
    return requestBody;
  }
  const pressedAt = consoleActionPressedAts.get(requestBody.actionId);
  return pressedAt === undefined ? requestBody : { ...requestBody, pressedAt };
};

export const clearConsoleActionAcceptance = (actionId: string): void => {
  acceptedConsoleActionIds.delete(actionId);
};

const announceConsoleActionAccepted = (actionId: string): void => {
  acceptedConsoleActionIds.add(actionId);
  for (const listener of consoleActionAcceptedListeners) listener(actionId);
};

export const subscribeConsoleActionAccepted = (
  listener: ConsoleActionAcceptedListener,
): (() => void) => {
  consoleActionAcceptedListeners.add(listener);
  return () => {
    consoleActionAcceptedListeners.delete(listener);
  };
};

export type ConsoleApiClient = {
  fetchItemBody: (
    url: string,
    signal?: AbortSignal,
    onSource?: (value: string, asOf?: number, fromLocalCopy?: boolean) => void,
    onNetworkFailure?: (cause: unknown) => void,
  ) => Promise<string>;
  fetchComments: (
    url: string,
    signal?: AbortSignal,
    onSource?: (
      value: ConsoleComment[],
      asOf?: number,
      fromLocalCopy?: boolean,
    ) => void,
    onNetworkFailure?: (cause: unknown) => void,
  ) => Promise<ConsoleComment[]>;
  fetchCrossReferences: (
    url: string,
    signal?: AbortSignal,
    onSource?: (
      value: ConsoleCrossReference[],
      asOf?: number,
      fromLocalCopy?: boolean,
    ) => void,
  ) => Promise<ConsoleCrossReference[]>;
  fetchPrFiles: (
    url: string,
    signal?: AbortSignal,
    onSource?: (
      value: ConsoleChangedFile[],
      asOf?: number,
      fromLocalCopy?: boolean,
    ) => void,
  ) => Promise<ConsoleChangedFile[]>;
  fetchPrCommits: (
    url: string,
    signal?: AbortSignal,
    onSource?: (
      value: ConsoleCommit[],
      asOf?: number,
      fromLocalCopy?: boolean,
    ) => void,
  ) => Promise<ConsoleCommit[]>;
  fetchRelatedPrs: (
    url: string,
    signal?: AbortSignal,
    onSource?: (
      value: ConsoleRelatedPullRequest[],
      asOf?: number,
      fromLocalCopy?: boolean,
    ) => void,
  ) => Promise<ConsoleRelatedPullRequest[]>;
  fetchIssueState: (
    url: string,
    signal?: AbortSignal,
    onSource?: (
      value: ConsoleIssueState,
      asOf?: number,
      fromLocalCopy?: boolean,
    ) => void,
  ) => Promise<ConsoleIssueState>;
  fetchPullRequestStatus: (
    url: string,
    signal?: AbortSignal,
    onSource?: (
      value: ConsolePullRequestStatus,
      asOf?: number,
      fromLocalCopy?: boolean,
    ) => void,
  ) => Promise<ConsolePullRequestStatus>;
};

export type ConsoleReviewRequest = {
  pjcode: string;
  action: string;
  prUrl: string;
  projectItemId: string;
  issueUrl?: string;
  commentBody?: string;
  issueCommentBody?: string;
  changedFilePath?: string;
  line?: number;
  side?: ConsoleReviewCommentSide;
  expectedStatusName?: string | null;
  headSha?: string;
  actionId?: string;
  openedToActionMs?: number;
  elapsedAction?: string;
  elapsedValue?: string;
};

export type ConsoleTriageRequest = {
  pjcode: string;
  action: string;
  issueUrl: string;
  projectItemId: string;
  statusName?: string;
  storyOptionId?: string;
  agentOptionId?: string;
  nextActionDate?: string;
  nextActionHour?: number | null;
  commentBody?: string;
  setStatusWhenCommentFails?: boolean;
  expectedStatusName?: string | null;
  actionId?: string;
  openedToActionMs?: number;
  elapsedAction?: string;
  elapsedValue?: string;
};

export type ConsoleIntmuxRequest = {
  pjcode: string;
  action: 'set_intmux';
  issueUrl: string;
  projectItemId: string;
  expectedStatusName?: string | null;
  actionId?: string;
  openedToActionMs?: number;
  elapsedAction?: string;
  elapsedValue?: string;
};

export type ConsoleReviewCommentSide = 'LEFT' | 'RIGHT';

export type ConsoleReviewCommentRequest = {
  pjcode: string;
  url: string;
  path: string;
  line: number;
  side: ConsoleReviewCommentSide;
  body: string;
  actionId?: string;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const getString = (value: unknown): string =>
  typeof value === 'string' ? value : '';

const getNumber = (value: unknown): number =>
  typeof value === 'number' ? value : 0;

const getBoolean = (value: unknown): boolean => value === true;

let elapsedCommentFailureHandler: ((url: string | null) => void) | null = null;

export const setElapsedCommentFailureHandler = (
  handler: ((url: string | null) => void) | null,
): void => {
  elapsedCommentFailureHandler = handler;
};

export const notifyElapsedCommentFailure = (
  body: unknown,
  url: string | null,
): void => {
  if (isRecord(body) && body.elapsedCommentFailed === true) {
    elapsedCommentFailureHandler?.(url);
  }
};

const CONSOLE_API_CACHE_NAME = 'console-api-v1';

const consoleItemDetailCacheKey = (
  apiPath: string,
  resourceUrl: string,
): string => `${apiPath}?url=${encodeURIComponent(resourceUrl)}`;

export type ConsoleItemDetailCacheSubject = {
  isPr: boolean;
  loadsRelatedPullRequests: boolean;
};

export const consoleItemDetailCacheKeys = (
  resourceUrl: string,
  subject: ConsoleItemDetailCacheSubject,
): string[] => {
  const apiPaths = [
    '/api/itembody',
    '/api/comments',
    '/api/issuetitle',
    ...(subject.isPr
      ? ['/api/prfiles', '/api/prcommits', '/api/pullrequeststatus']
      : []),
    ...(subject.loadsRelatedPullRequests ? ['/api/relatedprs'] : []),
  ];
  return apiPaths.map((apiPath) =>
    consoleItemDetailCacheKey(apiPath, resourceUrl),
  );
};

export const hasLocalCopyForKeys = async (keys: string[]): Promise<boolean> => {
  if (!('caches' in globalThis)) return false;
  try {
    const cache = await globalThis.caches.open(CONSOLE_API_CACHE_NAME);
    const matches = await Promise.all(keys.map((key) => cache.match(key)));
    return matches.every((match) => match !== undefined);
  } catch (e: unknown) {
    console.warn('Failed to check the local copy of a console item:', e);
    return false;
  }
};

export const readLocalItemMarkdownSources = async (
  itemUrl: string,
): Promise<string[] | null> => {
  if (!('caches' in globalThis)) return null;
  try {
    const cache = await globalThis.caches.open(CONSOLE_API_CACHE_NAME);
    const [bodyResponse, commentsResponse] = await Promise.all([
      cache.match(consoleItemDetailCacheKey('/api/itembody', itemUrl)),
      cache.match(consoleItemDetailCacheKey('/api/comments', itemUrl)),
    ]);
    if (bodyResponse === undefined || commentsResponse === undefined) {
      return null;
    }
    const [bodyPayload, commentsPayload] = await Promise.all([
      bodyResponse.json(),
      commentsResponse.json(),
    ]);
    const body = isRecord(bodyPayload) ? getString(bodyPayload.body) : '';
    return [
      body,
      ...parseComments(commentsPayload).map((comment) => comment.body),
    ];
  } catch (cause: unknown) {
    console.warn('Failed to read the local item markdown sources:', cause);
    return null;
  }
};

export const readLocalItemDetailCopies = async (
  itemUrl: string,
): Promise<{ body: string; comments: ConsoleComment[] } | null> => {
  const copies = await readLocalItemDetailCopiesWithAsOf(itemUrl);
  return copies === null
    ? null
    : { body: copies.body, comments: copies.comments };
};

export const readLocalItemDetailCopiesWithAsOf = async (
  itemUrl: string,
): Promise<{
  body: string;
  comments: ConsoleComment[];
  asOf?: number;
} | null> => {
  if (!('caches' in globalThis)) return null;
  try {
    const cache = await globalThis.caches.open(CONSOLE_API_CACHE_NAME);
    const [bodyResponse, commentsResponse] = await Promise.all([
      cache.match(consoleItemDetailCacheKey('/api/itembody', itemUrl)),
      cache.match(consoleItemDetailCacheKey('/api/comments', itemUrl)),
    ]);
    if (bodyResponse === undefined || commentsResponse === undefined)
      return null;
    const [bodyPayload, commentsPayload] = await Promise.all([
      bodyResponse.json(),
      commentsResponse.json(),
    ]);
    const bodyAsOf = Number(bodyResponse.headers?.get('X-Console-As-Of'));
    const commentsAsOf = Number(
      commentsResponse.headers?.get('X-Console-As-Of'),
    );
    const asOf =
      Number.isFinite(bodyAsOf) && Number.isFinite(commentsAsOf)
        ? Math.min(bodyAsOf, commentsAsOf)
        : Number.isFinite(bodyAsOf)
          ? bodyAsOf
          : Number.isFinite(commentsAsOf)
            ? commentsAsOf
            : undefined;
    return {
      body: isRecord(bodyPayload) ? getString(bodyPayload.body) : '',
      comments: parseComments(commentsPayload),
      ...(asOf === undefined ? {} : { asOf }),
    };
  } catch (cause: unknown) {
    console.warn('Failed to read the local item detail copies:', cause);
    return null;
  }
};

export const readLocalItemBodyCopy = async (
  itemUrl: string,
): Promise<string | null> => {
  if (!('caches' in globalThis)) return null;
  try {
    const cache = await globalThis.caches.open(CONSOLE_API_CACHE_NAME);
    const response = await cache.match(
      consoleItemDetailCacheKey('/api/itembody', itemUrl),
    );
    if (response === undefined) return null;
    const payload = await response.json();
    return isRecord(payload) ? getString(payload.body) : '';
  } catch (cause: unknown) {
    console.warn('Failed to read the local item body copy:', cause);
    return null;
  }
};

export const readLocalItemBodyCopyWithAsOf = async (
  itemUrl: string,
): Promise<ResourceLocalCopy<string> | null> => {
  if (!('caches' in globalThis)) return null;
  try {
    const cache = await globalThis.caches.open(CONSOLE_API_CACHE_NAME);
    const response = await cache.match(
      consoleItemDetailCacheKey('/api/itembody', itemUrl),
    );
    if (response === undefined) return null;
    const payload = await response.json();
    const asOf = Number(response.headers?.get('X-Console-As-Of'));
    return {
      value: isRecord(payload) ? getString(payload.body) : '',
      ...(Number.isFinite(asOf) ? { asOf } : {}),
    };
  } catch (cause: unknown) {
    console.warn('Failed to read the local item body copy:', cause);
    return null;
  }
};

export class ConsoleNetworkError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConsoleNetworkError';
  }
}

export class ConsoleOperationTimeoutError extends ConsoleNetworkError {
  constructor() {
    super(`Submit request timed out after ${SUBMIT_REQUEST_TIMEOUT_MS} ms`);
    this.name = 'ConsoleOperationTimeoutError';
  }
}

const inFlightConsoleOperationControllers = new Map<string, AbortController>();
const inFlightConsoleOperationHedges = new Map<string, () => void>();

export const forgetInFlightConsoleOperations = (): void => {
  for (const controller of inFlightConsoleOperationControllers.values())
    controller.abort();
  inFlightConsoleOperationControllers.clear();
  inFlightConsoleOperationHedges.clear();
};

export const registerConsoleOperationHedge = (
  actionId: string,
  hedge: () => void,
): void => {
  inFlightConsoleOperationHedges.set(actionId, hedge);
};

export const unregisterConsoleOperationHedge = (
  actionId: string,
  hedge: () => void,
): void => {
  if (inFlightConsoleOperationHedges.get(actionId) === hedge)
    inFlightConsoleOperationHedges.delete(actionId);
};

export const hedgeUnansweredConsoleOperations = (): void => {
  for (const hedge of inFlightConsoleOperationHedges.values()) hedge();
};

export const isNetworkError = (error: unknown): boolean =>
  error instanceof TypeError || error instanceof ConsoleNetworkError;

export const fetchResponseOrNetworkError = async (
  url: string,
  signal?: AbortSignal,
): Promise<Response> => {
  try {
    return signal === undefined
      ? await fetch(url)
      : await fetch(url, { signal });
  } catch (cause: unknown) {
    if (cause instanceof Error && cause.name === 'AbortError') throw cause;
    throw new ConsoleNetworkError(
      cause instanceof Error ? cause.message : String(cause),
    );
  }
};

export const runWithNetworkTimeout = async <T>(
  run: (signal: AbortSignal) => Promise<T>,
  timeoutMs: number,
  externalSignal?: AbortSignal,
): Promise<T> => {
  const controller = new AbortController();
  const abortFromExternalSignal = (): void => controller.abort();
  if (externalSignal?.aborted === true) {
    controller.abort();
  } else {
    externalSignal?.addEventListener('abort', abortFromExternalSignal, {
      once: true,
    });
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(
        new ConsoleNetworkError(`Request timed out after ${timeoutMs} ms`),
      );
    }, timeoutMs);
  });
  try {
    return await Promise.race([run(controller.signal), timedOut]);
  } finally {
    clearTimeout(timer);
    externalSignal?.removeEventListener('abort', abortFromExternalSignal);
  }
};

const UPSTREAM_UNAVAILABLE_STATUSES: ReadonlyArray<number> = [502, 503, 504];

export class ConsoleUpstreamUnavailableError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = 'ConsoleUpstreamUnavailableError';
    this.status = status;
  }
}

export class ConsoleServerError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = 'ConsoleServerError';
    this.status = status;
  }
}

export class ConsoleRateLimitedError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = 'ConsoleRateLimitedError';
    this.status = status;
  }
}

const RATE_LIMITED_STATUS = 429;

export const isConsoleServerSideFailure = (cause: unknown): boolean =>
  cause instanceof ConsoleServerError ||
  cause instanceof ConsoleUpstreamUnavailableError ||
  cause instanceof ConsoleRateLimitedError;

type LocalCopy = { payload: unknown; asOf: number | null };

const matchLocalCopyResponse = async (
  url: string,
): Promise<Response | undefined> => {
  if (!('caches' in globalThis)) return undefined;
  try {
    const cache = await globalThis.caches.open(CONSOLE_API_CACHE_NAME);
    return await cache.match(url);
  } catch (e: unknown) {
    console.warn('Failed to read the local copy of a console response:', e);
    return undefined;
  }
};

const matchLocalCopy = async (url: string): Promise<LocalCopy | undefined> => {
  try {
    const cached = await matchLocalCopyResponse(url);
    if (cached === undefined) return undefined;
    const asOf = Number(cached.headers?.get('X-Console-As-Of'));
    return {
      payload: await cached.json(),
      asOf: Number.isFinite(asOf) ? asOf : null,
    };
  } catch (e: unknown) {
    console.warn('Failed to read the local copy of a console response:', e);
    return undefined;
  }
};

const storeLocalCopyJson = async (
  url: string,
  payload: unknown,
  asOf?: number,
  onlyIfExisting = false,
): Promise<void> => {
  const existing = await matchLocalCopyResponse(url);
  if (onlyIfExisting && existing === undefined) return;
  const existingAsOf =
    existing === undefined
      ? null
      : Number(existing.headers?.get('X-Console-As-Of'));
  if (
    existing !== undefined &&
    (asOf === undefined ||
      (existingAsOf !== null &&
        Number.isFinite(existingAsOf) &&
        asOf <= existingAsOf))
  ) {
    return;
  }
  if (!('caches' in globalThis)) return;
  try {
    const cache = await globalThis.caches.open(CONSOLE_API_CACHE_NAME);
    await cache.put(
      url,
      new Response(JSON.stringify(payload), {
        headers: {
          'Content-Type': 'application/json',
          ...(asOf === undefined ? {} : { 'X-Console-As-Of': String(asOf) }),
        },
      }),
    );
  } catch (e: unknown) {
    console.warn('Failed to store the local copy of a console response:', e);
  }
};

export const storeLocalItemDetailCopies = async (
  itemUrl: string,
  body: string,
  comments: ConsoleComment[],
  asOf = Date.now(),
): Promise<void> => {
  await Promise.all([
    storeLocalCopyJson(
      consoleItemDetailCacheKey('/api/itembody', itemUrl),
      {
        body,
      },
      asOf,
    ),
    storeLocalCopyJson(
      consoleItemDetailCacheKey('/api/comments', itemUrl),
      { comments },
      asOf,
    ),
  ]);
};

export const storeLocalCopiesFromStoredDetails = async (
  details: Array<{ detail: object }>,
): Promise<void> => {
  const writes: Promise<void>[] = [];
  for (const { detail } of details) {
    const record = detail as {
      sourceUpdatedAt?: unknown;
      payloads?: unknown;
    };
    if (
      typeof record.sourceUpdatedAt !== 'string' ||
      !Number.isFinite(Date.parse(record.sourceUpdatedAt)) ||
      !isRecord(record.payloads)
    )
      continue;
    const asOf = Date.parse(record.sourceUpdatedAt);
    for (const [url, payload] of Object.entries(record.payloads)) {
      writes.push(storeLocalCopyJson(url, payload, asOf, true));
    }
  }
  await Promise.all(writes);
};

export const CONSOLE_SERVER_REACHABLE_EVENT = 'console-server-reachable';

export type ServerReachableDetail = {
  requestStartedAt: number | undefined;
};

export const announceServerReachable = (requestStartedAt?: number): void => {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(
      new CustomEvent<ServerReachableDetail>(CONSOLE_SERVER_REACHABLE_EVENT, {
        detail: { requestStartedAt },
      }),
    );
  }
};

export const CONSOLE_LOCAL_COPY_SERVED_EVENT = 'console-local-copy-served';

export const announceLocalCopyServed = (): void => {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event(CONSOLE_LOCAL_COPY_SERVED_EVENT));
  }
};

const localCopyServedRequestUrls = new Set<string>();

export const isConsoleResourceServedFromLocalCopy = (
  apiPath: string,
  resourceUrl: string,
): boolean =>
  localCopyServedRequestUrls.has(
    consoleItemDetailCacheKey(apiPath, resourceUrl),
  );

const recordResourceSource = (
  requestUrl: string,
  isLocalCopy: boolean,
): void => {
  if (isLocalCopy) {
    localCopyServedRequestUrls.add(requestUrl);
  } else {
    localCopyServedRequestUrls.delete(requestUrl);
  }
};

export const readJsonWithLocalCopy = async (
  url: string,
  readFromNetwork: (signal?: AbortSignal) => Promise<unknown>,
  serveOnNetworkFailure = true,
  onLocalCopySource?: (isLocalCopy: boolean) => void,
  onNetworkSource?: (value: unknown) => void,
  onNetworkFailure?: (cause: unknown) => void,
  onNetworkAsOf?: (value: unknown, asOf: number) => void,
  onSource?: (value: unknown, asOf?: number, fromLocalCopy?: boolean) => void,
): Promise<unknown> => {
  const requestStartedAt = performance.now();
  const networkAsOf = Date.now();
  const networkController = new AbortController();
  const networkResult = readFromNetwork(networkController.signal).then(
    (value) => ({ ok: true as const, value }),
    (cause: unknown) => ({ ok: false as const, cause }),
  );
  let localCopyTimer: ReturnType<typeof setTimeout> | undefined;
  const localCopyResult =
    serveOnNetworkFailure === true
      ? new Promise<{ localCopy: LocalCopy | undefined }>((resolve) => {
          localCopyTimer = setTimeout(() => {
            void matchLocalCopy(url).then((localCopy) =>
              resolve({ localCopy }),
            );
          }, 0);
        })
      : undefined;
  const firstResult =
    localCopyResult === undefined
      ? await networkResult
      : await Promise.race([networkResult, localCopyResult]);
  if (!('localCopy' in firstResult) && localCopyTimer !== undefined) {
    clearTimeout(localCopyTimer);
  }

  if ('localCopy' in firstResult && firstResult.localCopy !== undefined) {
    onLocalCopySource?.(true);
    onSource?.(
      firstResult.localCopy.payload,
      firstResult.localCopy.asOf === null
        ? undefined
        : firstResult.localCopy.asOf,
      true,
    );
    void networkResult.then((result) => {
      if (result.ok) {
        onLocalCopySource?.(false);
        onNetworkSource?.(result.value);
        onNetworkAsOf?.(result.value, networkAsOf);
        onSource?.(result.value, networkAsOf, false);
        void storeLocalCopyJson(url, result.value, networkAsOf);
        announceServerReachable(requestStartedAt);
      } else {
        onNetworkFailure?.(result.cause);
        console.warn(
          'Failed to refresh a stored console response:',
          result.cause,
        );
      }
    });
    return firstResult.localCopy.payload;
  }

  const result = 'localCopy' in firstResult ? await networkResult : firstResult;
  if (!result.ok) {
    const isUnreachable =
      result.cause instanceof ConsoleNetworkError ||
      result.cause instanceof ConsoleUpstreamUnavailableError;
    if (!isUnreachable || !serveOnNetworkFailure) throw result.cause;
    const localCopy =
      'localCopy' in firstResult
        ? firstResult.localCopy
        : await matchLocalCopy(url);
    if (localCopy === undefined) throw result.cause;
    onNetworkFailure?.(result.cause);
    onLocalCopySource?.(true);
    announceLocalCopyServed();
    onSource?.(
      localCopy.payload,
      localCopy.asOf === null ? undefined : localCopy.asOf,
      true,
    );
    return localCopy.payload;
  }
  onLocalCopySource?.(false);
  onNetworkSource?.(result.value);
  onNetworkAsOf?.(result.value, networkAsOf);
  onSource?.(result.value, networkAsOf, false);
  void storeLocalCopyJson(url, result.value, networkAsOf);
  announceServerReachable(requestStartedAt);
  return result.value;
};

const requestJson = async (
  apiPath: string,
  resourceUrl: string,
  serveOnNetworkFailure = true,
  signal?: AbortSignal,
  onNetworkSource?: (
    value: unknown,
    asOf?: number,
    fromLocalCopy?: boolean,
  ) => void,
  onNetworkFailure?: (cause: unknown) => void,
  onSource?: (value: unknown, asOf?: number, fromLocalCopy?: boolean) => void,
): Promise<unknown> => {
  const url = consoleItemDetailCacheKey(apiPath, resourceUrl);
  return readJsonWithLocalCopy(
    url,
    (networkSignal) =>
      runWithNetworkTimeout(
        async (timedSignal) => {
          const response = await fetchResponseOrNetworkError(url, timedSignal);
          if (!response.ok) {
            let errorMessage = `HTTP ${response.status}`;
            try {
              const payload: unknown = await response.json();
              if (
                isRecord(payload) &&
                typeof payload.error === 'string' &&
                payload.error.length > 0
              ) {
                errorMessage = payload.error;
              }
            } catch (e: unknown) {
              console.warn(
                'Failed to parse error body from non-ok response:',
                e,
              );
            }
            if (UPSTREAM_UNAVAILABLE_STATUSES.includes(response.status)) {
              throw new ConsoleUpstreamUnavailableError(
                errorMessage,
                response.status,
              );
            }
            if (response.status === RATE_LIMITED_STATUS) {
              throw new ConsoleRateLimitedError(errorMessage, response.status);
            }
            if (response.status >= 500) {
              throw new ConsoleServerError(errorMessage, response.status);
            }
            throw new Error(errorMessage);
          }
          return response.json();
        },
        CONSOLE_DETAIL_READ_TIMEOUT_MS,
        signal === undefined
          ? networkSignal
          : networkSignal === undefined
            ? signal
            : AbortSignal.any([signal, networkSignal]),
      ),
    serveOnNetworkFailure && !(signal?.aborted ?? false),
    (isLocalCopy) => recordResourceSource(url, isLocalCopy),
    apiPath === '/api/itembody' || apiPath === '/api/comments'
      ? () => {
          recordResourceSource(url, false);
        }
      : undefined,
    onNetworkFailure,
    apiPath === '/api/itembody' || apiPath === '/api/comments'
      ? (value, asOf) => onNetworkSource?.(value, asOf)
      : undefined,
    onSource,
  );
};

export const parseComments = (payload: unknown): ConsoleComment[] => {
  if (!isRecord(payload) || !Array.isArray(payload.comments)) {
    return [];
  }
  return payload.comments.filter(isRecord).map((comment) => ({
    id: getNumber(comment.id),
    author: getString(comment.author),
    body: getString(comment.body),
    createdAt: getString(comment.createdAt),
  }));
};

const parseCrossReferenceSource = (
  source: Record<string, unknown>,
): ConsoleCrossReferenceSource => {
  const kind =
    getString(source.kind) === 'pull_request' ? 'pull_request' : 'issue';
  const state = getString(source.state);
  const stateReason = getString(source.stateReason);
  return {
    kind,
    repositoryNameWithOwner: getString(source.repositoryNameWithOwner),
    number: getNumber(source.number),
    title: getString(source.title),
    state: state === 'merged' || state === 'closed' ? state : 'open',
    stateReason:
      stateReason === 'completed' || stateReason === 'not_planned'
        ? stateReason
        : null,
    url: getString(source.url),
  };
};

export const parseCrossReferences = (
  payload: unknown,
): ConsoleCrossReference[] => {
  if (!isRecord(payload) || !Array.isArray(payload.crossReferences)) {
    return [];
  }
  return payload.crossReferences.filter(isRecord).flatMap((reference) =>
    isRecord(reference.source)
      ? [
          {
            referencedAt: getString(reference.referencedAt),
            source: parseCrossReferenceSource(reference.source),
          },
        ]
      : [],
  );
};

export const parseFiles = (payload: unknown): ConsoleChangedFile[] => {
  if (!isRecord(payload) || !Array.isArray(payload.files)) {
    return [];
  }
  return payload.files.filter(isRecord).map((file) => ({
    path: getString(file.path) || getString(file.filename),
    additions: getNumber(file.additions),
    deletions: getNumber(file.deletions),
    status: getString(file.status),
    patch: typeof file.patch === 'string' ? file.patch : null,
    rawUrl: typeof file.rawUrl === 'string' ? file.rawUrl : null,
  }));
};

export const parseCommits = (payload: unknown): ConsoleCommit[] => {
  if (!isRecord(payload) || !Array.isArray(payload.commits)) {
    return [];
  }
  return payload.commits.filter(isRecord).map((commit) => ({
    sha: getString(commit.sha),
    message: getString(commit.message),
    author: getString(commit.author),
    authoredAt: getString(commit.authoredAt),
  }));
};

const parseSummary = (value: unknown): ConsoleRelatedPullRequest['summary'] => {
  if (!isRecord(value)) {
    return null;
  }
  return {
    title: getString(value.title),
    body: getString(value.body),
    additions: getNumber(value.additions),
    deletions: getNumber(value.deletions),
    changedFiles: getNumber(value.changedFiles),
  };
};

const parseStringArray = (value: unknown): string[] =>
  Array.isArray(value)
    ? value.filter((name): name is string => typeof name === 'string')
    : [];

const parseMergeableStatus = (value: unknown): ConsoleMergeableStatus => {
  if (value === 'MERGEABLE') {
    return 'MERGEABLE';
  }
  if (value === 'CONFLICTING') {
    return 'CONFLICTING';
  }
  return 'UNKNOWN';
};

const parseCiStatusAvailability = (
  value: unknown,
): ConsoleRelatedPullRequest['ciStatusAvailability'] => {
  if (value === 'AVAILABLE' || value === 'UNAVAILABLE') {
    return value;
  }
  throw new Error(
    `ciStatusAvailability must be 'AVAILABLE' or 'UNAVAILABLE', received ${JSON.stringify(value)}`,
  );
};

export const parseRelatedPrs = (
  payload: unknown,
): ConsoleRelatedPullRequest[] => {
  if (!isRecord(payload) || !Array.isArray(payload.relatedPullRequests)) {
    return [];
  }
  return payload.relatedPullRequests.filter(isRecord).map((pr) => ({
    url: getString(pr.url),
    branchName: typeof pr.branchName === 'string' ? pr.branchName : null,
    createdAt: getString(pr.createdAt),
    isDraft: getBoolean(pr.isDraft),
    isConflicted: getBoolean(pr.isConflicted),
    mergeableStatus: parseMergeableStatus(pr.mergeableStatus),
    isPassedAllCiJob: getBoolean(pr.isPassedAllCiJob),
    isCiStateSuccess: getBoolean(pr.isCiStateSuccess),
    isResolvedAllReviewComments: getBoolean(pr.isResolvedAllReviewComments),
    isBranchOutOfDate: getBoolean(pr.isBranchOutOfDate),
    missingRequiredCheckNames: parseStringArray(pr.missingRequiredCheckNames),
    ciStatusAvailability: parseCiStatusAvailability(pr.ciStatusAvailability),
    summary: parseSummary(pr.summary),
  }));
};

export const parsePullRequestStatus = (
  payload: unknown,
): ConsolePullRequestStatus => {
  if (!isRecord(payload) || !isRecord(payload.status)) {
    return {
      found: false,
      isConflicted: false,
      mergeableStatus: 'UNKNOWN',
      isPassedAllCiJob: false,
      isCiStateSuccess: false,
      isBranchOutOfDate: false,
      missingRequiredCheckNames: [],
    };
  }
  const status = payload.status;
  return {
    found: true,
    isConflicted: getBoolean(status.isConflicted),
    mergeableStatus: parseMergeableStatus(status.mergeableStatus),
    isPassedAllCiJob: getBoolean(status.isPassedAllCiJob),
    isCiStateSuccess: getBoolean(status.isCiStateSuccess),
    isBranchOutOfDate: getBoolean(status.isBranchOutOfDate),
    missingRequiredCheckNames: parseStringArray(
      status.missingRequiredCheckNames,
    ),
  };
};

export const parseState = (payload: unknown): ConsoleIssueState => {
  if (!isRecord(payload)) {
    return {
      state: 'open',
      merged: false,
      isPullRequest: false,
      title: '',
      stateReason: '',
    };
  }
  return {
    state: getString(payload.state) || 'open',
    merged: getBoolean(payload.merged),
    isPullRequest: getBoolean(payload.isPullRequest),
    title: getString(payload.title),
    stateReason: getString(payload.stateReason),
  };
};

export const createConsoleApiClient = (
  options: { localCopyFallback?: boolean } = {},
): ConsoleApiClient => {
  const serveOnNetworkFailure = options.localCopyFallback ?? true;
  const readDetail = (
    apiPath: string,
    url: string,
    signal?: AbortSignal,
    onNetworkSource?: (payload: unknown, asOf?: number) => void,
    onNetworkFailure?: (cause: unknown) => void,
    onSource?: (
      payload: unknown,
      asOf?: number,
      fromLocalCopy?: boolean,
    ) => void,
  ): Promise<unknown> =>
    requestJson(
      apiPath,
      url,
      serveOnNetworkFailure,
      signal,
      onNetworkSource,
      onNetworkFailure,
      onSource,
    );
  return {
    fetchItemBody: async (url, signal, onSource, onNetworkFailure) => {
      const payload = await readDetail(
        '/api/itembody',
        url,
        signal,
        undefined,
        onNetworkFailure,
        (value, asOf, fromLocalCopy) =>
          onSource?.(
            isRecord(value) ? getString(value.body) : '',
            asOf,
            fromLocalCopy,
          ),
      );
      return isRecord(payload) ? getString(payload.body) : '';
    },
    fetchComments: async (url, signal, onSource, onNetworkFailure) => {
      const payload = await readDetail(
        '/api/comments',
        url,
        signal,
        undefined,
        onNetworkFailure,
        (value, asOf, fromLocalCopy) =>
          onSource?.(parseComments(value), asOf, fromLocalCopy),
      );
      return parseComments(payload);
    },
    fetchCrossReferences: async (url, signal, onSource) =>
      parseCrossReferences(
        await readDetail(
          '/api/crossreferences',
          url,
          signal,
          undefined,
          undefined,
          (value, asOf, fromLocalCopy) =>
            onSource?.(parseCrossReferences(value), asOf, fromLocalCopy),
        ),
      ),
    fetchPrFiles: async (url, signal, onSource) =>
      parseFiles(
        await readDetail(
          '/api/prfiles',
          url,
          signal,
          undefined,
          undefined,
          (value, asOf, fromLocalCopy) =>
            onSource?.(parseFiles(value), asOf, fromLocalCopy),
        ),
      ),
    fetchPrCommits: async (url, signal, onSource) =>
      parseCommits(
        await readDetail(
          '/api/prcommits',
          url,
          signal,
          undefined,
          undefined,
          (value, asOf, fromLocalCopy) =>
            onSource?.(parseCommits(value), asOf, fromLocalCopy),
        ),
      ),
    fetchRelatedPrs: async (url, signal, onSource) =>
      parseRelatedPrs(
        await readDetail(
          '/api/relatedprs',
          url,
          signal,
          undefined,
          undefined,
          (value, asOf, fromLocalCopy) =>
            onSource?.(parseRelatedPrs(value), asOf, fromLocalCopy),
        ),
      ),
    fetchIssueState: async (url, signal, onSource) =>
      parseState(
        await readDetail(
          '/api/issuetitle',
          url,
          signal,
          undefined,
          undefined,
          (value, asOf, fromLocalCopy) =>
            onSource?.(parseState(value), asOf, fromLocalCopy),
        ),
      ),
    fetchPullRequestStatus: async (url, signal, onSource) =>
      parsePullRequestStatus(
        await readDetail(
          '/api/pullrequeststatus',
          url,
          signal,
          undefined,
          undefined,
          (value, asOf, fromLocalCopy) =>
            onSource?.(parsePullRequestStatus(value), asOf, fromLocalCopy),
        ),
      ),
  };
};

export type ConsoleLocalCopyReaders = {
  readItemBody: (url: string) => Promise<string | undefined>;
  readComments: (url: string) => Promise<ConsoleComment[] | undefined>;
  readCrossReferences: (
    url: string,
  ) => Promise<ConsoleCrossReference[] | undefined>;
  readPrFiles: (url: string) => Promise<ConsoleChangedFile[] | undefined>;
  readPrCommits: (url: string) => Promise<ConsoleCommit[] | undefined>;
  readRelatedPrs: (
    url: string,
  ) => Promise<ConsoleRelatedPullRequest[] | undefined>;
  readIssueState: (url: string) => Promise<ConsoleIssueState | undefined>;
  readPullRequestStatus: (
    url: string,
  ) => Promise<ConsolePullRequestStatus | undefined>;
  readItemBodyWithAsOf: (
    url: string,
  ) => Promise<ResourceLocalCopy<string> | undefined>;
  readCommentsWithAsOf: (
    url: string,
  ) => Promise<ResourceLocalCopy<ConsoleComment[]> | undefined>;
  readCrossReferencesWithAsOf: (
    url: string,
  ) => Promise<ResourceLocalCopy<ConsoleCrossReference[]> | undefined>;
  readPrFilesWithAsOf: (
    url: string,
  ) => Promise<ResourceLocalCopy<ConsoleChangedFile[]> | undefined>;
  readPrCommitsWithAsOf: (
    url: string,
  ) => Promise<ResourceLocalCopy<ConsoleCommit[]> | undefined>;
  readRelatedPrsWithAsOf: (
    url: string,
  ) => Promise<ResourceLocalCopy<ConsoleRelatedPullRequest[]> | undefined>;
  readIssueStateWithAsOf: (
    url: string,
  ) => Promise<ResourceLocalCopy<ConsoleIssueState> | undefined>;
  readPullRequestStatusWithAsOf: (
    url: string,
  ) => Promise<ResourceLocalCopy<ConsolePullRequestStatus> | undefined>;
};

export const createConsoleLocalCopyReaders = (): ConsoleLocalCopyReaders => {
  const readLocalWithAsOf =
    <T>(apiPath: string, parse: (payload: unknown) => T) =>
    async (url: string): Promise<ResourceLocalCopy<T> | undefined> => {
      const copy = await matchLocalCopy(
        consoleItemDetailCacheKey(apiPath, url),
      );
      return copy === undefined
        ? undefined
        : {
            value: parse(copy.payload),
            ...(copy.asOf === null ? {} : { asOf: copy.asOf }),
          };
    };
  const result = {
    readItemBodyWithAsOf: readLocalWithAsOf('/api/itembody', (payload) =>
      isRecord(payload) ? getString(payload.body) : '',
    ),
    readCommentsWithAsOf: readLocalWithAsOf('/api/comments', parseComments),
    readCrossReferencesWithAsOf: readLocalWithAsOf(
      '/api/crossreferences',
      parseCrossReferences,
    ),
    readPrFilesWithAsOf: readLocalWithAsOf('/api/prfiles', parseFiles),
    readPrCommitsWithAsOf: readLocalWithAsOf('/api/prcommits', parseCommits),
    readRelatedPrsWithAsOf: readLocalWithAsOf(
      '/api/relatedprs',
      parseRelatedPrs,
    ),
    readIssueStateWithAsOf: readLocalWithAsOf('/api/issuetitle', parseState),
    readPullRequestStatusWithAsOf: readLocalWithAsOf(
      '/api/pullrequeststatus',
      parsePullRequestStatus,
    ),
  };
  return {
    ...result,
    readItemBody: async (url) =>
      (await result.readItemBodyWithAsOf(url))?.value,
    readComments: async (url) =>
      (await result.readCommentsWithAsOf(url))?.value,
    readCrossReferences: async (url) =>
      (await result.readCrossReferencesWithAsOf(url))?.value,
    readPrFiles: async (url) => (await result.readPrFilesWithAsOf(url))?.value,
    readPrCommits: async (url) =>
      (await result.readPrCommitsWithAsOf(url))?.value,
    readRelatedPrs: async (url) =>
      (await result.readRelatedPrsWithAsOf(url))?.value,
    readIssueState: async (url) =>
      (await result.readIssueStateWithAsOf(url))?.value,
    readPullRequestStatus: async (url) =>
      (await result.readPullRequestStatusWithAsOf(url))?.value,
  };
};

export const hasLocalItemDetailCopy = async (
  target: ConsoleItemDetailCacheSubject & { url: string },
): Promise<boolean> => {
  if (
    !(await hasLocalCopyForKeys(consoleItemDetailCacheKeys(target.url, target)))
  ) {
    return false;
  }
  if (!target.loadsRelatedPullRequests) {
    return true;
  }
  try {
    const relatedPullRequests =
      await createConsoleLocalCopyReaders().readRelatedPrs(target.url);
    if (relatedPullRequests === undefined) {
      return false;
    }
    return await hasLocalCopyForKeys(
      relatedPullRequests.flatMap((pullRequest) => [
        consoleItemDetailCacheKey('/api/prfiles', pullRequest.url),
        consoleItemDetailCacheKey('/api/prcommits', pullRequest.url),
      ]),
    );
  } catch (cause: unknown) {
    console.warn('Failed to read the stored related pull requests:', cause);
    return false;
  }
};

export const hasLocalItemEssentialsCopy = (target: {
  url: string;
}): Promise<boolean> =>
  hasLocalCopyForKeys([
    consoleItemDetailCacheKey('/api/itembody', target.url),
    consoleItemDetailCacheKey('/api/comments', target.url),
  ]);

export class ConsoleOperationRejectedError extends Error {
  readonly commentPosted: boolean | null;
  readonly httpStatus: number | null;
  readonly payload: Record<string, unknown> | null;

  constructor(
    message: string,
    commentPosted: boolean | null,
    httpStatus: number | null = null,
    payload: Record<string, unknown> | null = null,
  ) {
    super(message);
    this.name = 'ConsoleOperationRejectedError';
    this.commentPosted = commentPosted;
    this.httpStatus = httpStatus;
    this.payload = payload;
  }
}

const readOperationRawBody = async (response: Response): Promise<string> =>
  typeof response.text === 'function'
    ? await response.text().catch(() => '')
    : typeof response.json === 'function'
      ? JSON.stringify(await response.json().catch(() => ({})))
      : '';

const readOperationSuccessRawBody = async (
  response: Response,
): Promise<string> => {
  if (typeof response.text !== 'function')
    return readOperationRawBody(response);
  try {
    return await response.text();
  } catch {
    throw new ConsoleNetworkError(
      'The response body was cut off before it could be read',
    );
  }
};

const parseJsonRecord = (raw: string): Record<string, unknown> | null => {
  try {
    const parsed: unknown = JSON.parse(raw);
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
};

const operationErrorReasonFrom = (raw: string, status: number): string => {
  if (raw.length === 0) {
    return `HTTP ${status}`;
  }
  const record = parseJsonRecord(raw);
  if (record !== null && typeof record.error === 'string') {
    const rateLimitSuffix =
      typeof record.rateLimitResetAt === 'string'
        ? `; Rate limit resets at ${record.rateLimitResetAt}.`
        : '';
    return `${record.error}${rateLimitSuffix}`;
  }
  if (record !== null) return `HTTP ${status}`;
  return raw;
};

const readOperationErrorReason = async (response: Response): Promise<string> =>
  operationErrorReasonFrom(
    await readOperationRawBody(response),
    response.status,
  );

const ACTION_STATUS_POLL_INTERVAL_MS = 500;
const ACTION_IN_PROGRESS_MAX_WAIT_MS = 300_000;

type ConsoleActionStatusWaitResult =
  | { state: 'completed'; statusCode: number; result: unknown }
  | {
      state: 'failed';
      statusCode: number;
      error: string;
      result?: unknown;
    }
  | { state: 'legacy'; payload: unknown };

const waitForConsoleActionStatus = async (
  actionId: string,
): Promise<ConsoleActionStatusWaitResult> => {
  const startedAt = Date.now();
  let pollAgain = false;
  const status = createStatusSocketFallback({
    apiPath: '/api/actionstatus',
    body: { actionId },
  });
  for (;;) {
    if (pollAgain) {
      await new Promise<void>((resolve) =>
        setTimeout(resolve, ACTION_STATUS_POLL_INTERVAL_MS),
      );
    }
    pollAgain = true;
    const reply = await status.ask(() => {
      const controller = new AbortController();
      return resolveBeforeDeadline(
        (async () => {
          const response = await fetch('/api/actionstatus', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ actionId }),
            signal: controller.signal,
          });
          let raw: string;
          try {
            raw = await readOperationSuccessRawBody(response);
          } catch {
            return null;
          }
          return {
            statusCode: response.status,
            payload: JSON.parse(raw) as unknown,
          };
        })(),
        CONSOLE_STATUS_FETCH_TIMEOUT_MS,
        controller,
      );
    });
    if (reply === null) continue;
    const payload = reply.payload;
    if (!isRecord(payload)) return { state: 'legacy', payload };
    if (payload.state === 'completed' && 'result' in payload) {
      acceptedConsoleActionIds.delete(actionId);
      return {
        state: 'completed',
        statusCode:
          typeof payload.statusCode === 'number' ? payload.statusCode : 200,
        result: payload.result,
      };
    }
    if (payload.state === 'failed') {
      acceptedConsoleActionIds.delete(actionId);
      return {
        state: 'failed',
        statusCode:
          typeof payload.statusCode === 'number' ? payload.statusCode : 500,
        error:
          typeof payload.error === 'string' ? payload.error : 'Action failed',
        ...(payload.result === undefined ? {} : { result: payload.result }),
      };
    }
    if (payload.state === 'unknown') {
      acceptedConsoleActionIds.delete(actionId);
      return {
        state: 'failed',
        statusCode: 409,
        error: 'The server no longer has the accepted action result.',
      };
    }
    if (Date.now() - startedAt >= ACTION_IN_PROGRESS_MAX_WAIT_MS) {
      throw new Error(
        `Action is still in progress after ${ACTION_IN_PROGRESS_MAX_WAIT_MS} ms`,
      );
    }
  }
};

const postConsoleOperationPayload = async (
  apiPath: string,
  requestBodyWithoutPressedAt: Record<string, unknown>,
  predecessorActionId?: string,
): Promise<unknown> => {
  const requestBody = withRegisteredPressedAt(requestBodyWithoutPressedAt);
  if (
    typeof requestBody.actionId === 'string' &&
    acceptedConsoleActionIds.has(requestBody.actionId)
  ) {
    return { ok: true, state: 'in_progress', actionId: requestBody.actionId };
  }
  const hasActionId =
    CONSOLE_ACTION_ACCEPTS_IN_PROGRESS_PATHS.has(apiPath) &&
    typeof requestBody.actionId === 'string';
  const actionId = hasActionId ? String(requestBody.actionId) : undefined;
  const controller = hasActionId ? new AbortController() : undefined;
  if (actionId !== undefined) stopConsoleActionRetry(actionId);
  let rejectAtCeiling: ((cause: ConsoleOperationTimeoutError) => void) | null =
    null;
  const socketAvailable = typeof WebSocket !== 'undefined';
  const timeout = hasActionId
    ? setTimeout(() => {
        if (actionId !== undefined)
          startConsoleActionRetry({
            actionId,
            apiPath,
            body: requestBody,
            predecessorActionId,
          });
        controller?.abort('timeout');
        rejectAtCeiling?.(new ConsoleOperationTimeoutError());
      }, SUBMIT_REQUEST_TIMEOUT_MS)
    : undefined;
  if (actionId !== undefined && controller !== undefined)
    inFlightConsoleOperationControllers.set(actionId, controller);
  const sendRequest = async (useSocket = false): Promise<unknown> => {
    let responseReceived = false;
    try {
      const socketResult =
        useSocket && socketAvailable
          ? await sendConsoleOperationOverStaggeredSockets({
              apiPath,
              body: requestBody,
              predecessorActionId,
              signal: controller?.signal,
            })
          : null;
      const response =
        socketResult !== null
          ? ({
              ok:
                socketResult.statusCode >= 200 && socketResult.statusCode < 300,
              status: socketResult.statusCode,
              text: async () => JSON.stringify(socketResult.payload),
            } as Response)
          : await sharedConsoleRequestPriorityGate.runForegroundWrite(() =>
              fetch(apiPath, {
                method: 'POST',
                headers: {
                  'Content-Type': 'application/json',
                  ...(predecessorActionId === undefined
                    ? {}
                    : {
                        'x-console-predecessor-action-id': predecessorActionId,
                      }),
                },
                body: JSON.stringify(requestBody),
                ...(controller === undefined
                  ? {}
                  : { signal: controller.signal }),
              }),
            );
      responseReceived = true;
      const raw = response.ok
        ? await readOperationSuccessRawBody(response)
        : await readOperationRawBody(response);
      const payload = parseJsonRecord(raw);
      if (!response.ok || payload === null || payload.ok === false) {
        if (payload === null && raw.length === 0 && response.ok) {
          JSON.parse(raw);
        }
        throw new ConsoleOperationRejectedError(
          operationErrorReasonFrom(raw, response.status),
          payload !== null && typeof payload.commentPosted === 'boolean'
            ? payload.commentPosted
            : null,
          response.status,
          payload,
        );
      }
      return payload;
    } catch (cause: unknown) {
      if (controller?.signal.aborted && !responseReceived)
        throw new ConsoleOperationTimeoutError();
      throw cause;
    }
  };
  if (actionId === undefined || controller === undefined) {
    try {
      return await sendRequest();
    } finally {
      if (timeout !== undefined) clearTimeout(timeout);
    }
  }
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
  rejectAtCeiling = rejectOutcome;
  controller.signal.addEventListener(
    'abort',
    () => {
      rejectOutcome(new ConsoleOperationTimeoutError());
    },
    { once: true },
  );
  let finished = false;
  const startRequest = (useSocket = false): void => {
    void sendRequest(useSocket).then(
      (payload) => {
        resolveOutcome(payload);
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
      controller.signal.aborted ||
      secondStarted ||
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
  registerConsoleOperationHedge(actionId, hedge);
  const hedgeTimer = setTimeout(() => {
    if (
      typeof document === 'undefined' ||
      document.visibilityState !== 'hidden'
    )
      hedge();
  }, SUBMIT_HEDGE_DELAY_MS);
  try {
    startRequest();
    return await outcome;
  } finally {
    finished = true;
    controller.abort();
    clearTimeout(hedgeTimer);
    clearTimeout(socketTimer);
    if (timeout !== undefined) clearTimeout(timeout);
    unregisterConsoleOperationHedge(actionId, hedge);
    if (
      actionId !== undefined &&
      controller !== undefined &&
      inFlightConsoleOperationControllers.get(actionId) === controller
    )
      inFlightConsoleOperationControllers.delete(actionId);
  }
};

export const postConsoleOperation = async <T extends Record<string, unknown>>(
  apiPath: string,
  body: T,
  itemUrl: string | null = null,
): Promise<unknown> => {
  const predecessorActionId =
    typeof body.actionId === 'string'
      ? consoleActionPredecessors.get(body.actionId)
      : undefined;
  const requestBody =
    CONSOLE_ACTION_ACCEPTS_IN_PROGRESS_PATHS.has(apiPath) &&
    typeof body.actionId === 'string' &&
    body.actionId.length > 0
      ? { ...body, acceptsInProgress: true }
      : body;
  const payload = await postConsoleOperationPayload(
    apiPath,
    requestBody,
    predecessorActionId,
  );
  const acceptedActionId =
    isRecord(payload) &&
    payload.state === 'in_progress' &&
    typeof payload.actionId === 'string'
      ? payload.actionId
      : null;
  if (acceptedActionId !== null) {
    announceConsoleActionAccepted(acceptedActionId);
  }
  const finalPayload =
    acceptedActionId !== null
      ? await waitForConsoleActionStatus(acceptedActionId)
      : { state: 'legacy' as const, payload };
  if (finalPayload.state === 'failed') {
    const failurePayload = isRecord(finalPayload.result)
      ? finalPayload.result
      : null;
    throw new ConsoleOperationRejectedError(
      operationErrorReasonFrom(
        JSON.stringify({ error: finalPayload.error, ...failurePayload }),
        finalPayload.statusCode,
      ),
      failurePayload !== null &&
        typeof failurePayload.commentPosted === 'boolean'
        ? failurePayload.commentPosted
        : null,
      finalPayload.statusCode,
      failurePayload,
    );
  }
  const resolvedPayload =
    finalPayload.state === 'completed'
      ? finalPayload.result
      : finalPayload.payload;
  if (
    !isRecord(resolvedPayload) ||
    resolvedPayload.ok === false ||
    resolvedPayload.state === 'failed'
  ) {
    throw new ConsoleOperationRejectedError('Action failed', null, 500, null);
  }
  notifyElapsedCommentFailure(resolvedPayload, itemUrl);
  return resolvedPayload;
};

const isTimerSettings = (value: unknown): value is TimerSettings => {
  if (
    !isRecord(value) ||
    typeof value.timerMode !== 'boolean' ||
    value.projectMinutes === null ||
    typeof value.projectMinutes !== 'object' ||
    Array.isArray(value.projectMinutes)
  ) {
    return false;
  }
  return Object.values(value.projectMinutes).every(
    (minutes) =>
      typeof minutes === 'number' && Number.isInteger(minutes) && minutes >= 0,
  );
};

export const fetchConsoleTimerSettings =
  async (): Promise<TimerSettings | null> => {
    const response = await fetch('/api/timersettings');
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }
    const payload: unknown = await response.json();
    if (payload === null) {
      return null;
    }
    if (!isTimerSettings(payload)) {
      throw new Error('Invalid timer settings response');
    }
    return payload;
  };

export const saveConsoleTimerSettings = async (
  settings: TimerSettings,
): Promise<TimerSettings> => {
  const response = await fetch('/api/timersettings', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(settings),
  });
  if (!response.ok) {
    throw new Error(`HTTP ${response.status}`);
  }
  const payload: unknown = await response.json();
  if (!isTimerSettings(payload)) {
    throw new Error('Invalid timer settings response');
  }
  return payload;
};

export const COMMENT_OPERATION_PATH = '/api/comment';

export type ConsoleCommentRequest = {
  pjcode: string;
  url: string;
  body: string;
  actionId?: string;
  openedToActionMs?: number;
  elapsedAction?: string;
  elapsedValue?: string;
};

export type ConsoleCommentResult =
  | { posted: true; comment: ConsoleComment }
  | {
      posted: false;
      error: string;
      rateLimitResetAt: string | null;
      commentPosted?: false;
    };

const parseCommentRecord = (
  commentRecord: Record<string, unknown>,
): ConsoleComment => ({
  id: getNumber(commentRecord.id),
  author: getString(commentRecord.author),
  body: getString(commentRecord.body),
  createdAt: getString(commentRecord.createdAt),
});

export const postConsoleComment = async (
  request: ConsoleCommentRequest,
): Promise<ConsoleCommentResult> => {
  assertNoUnfinishedUploadPlaceholder(request.body);
  let payload: unknown;
  if (typeof request.actionId === 'string' && request.actionId.length > 0) {
    try {
      payload = await postConsoleOperation(
        COMMENT_OPERATION_PATH,
        request,
        request.url,
      );
    } catch (error: unknown) {
      if (!(error instanceof ConsoleOperationRejectedError)) throw error;
      return {
        posted: false,
        error:
          typeof error.payload?.error === 'string'
            ? error.payload.error
            : error.message,
        rateLimitResetAt:
          typeof error.payload?.rateLimitResetAt === 'string'
            ? error.payload.rateLimitResetAt
            : null,
        ...(error.commentPosted === false
          ? { commentPosted: false as const }
          : {}),
      };
    }
  } else {
    const response = await sharedConsoleRequestPriorityGate.runForegroundWrite(
      () =>
        fetch(COMMENT_OPERATION_PATH, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(request),
        }),
    );
    if (!response.ok) {
      const raw = await readOperationRawBody(response);
      return {
        posted: false,
        error: operationErrorReasonFrom(raw, response.status),
        rateLimitResetAt: null,
        ...(parseJsonRecord(raw)?.commentPosted === false
          ? { commentPosted: false as const }
          : {}),
      };
    }
    payload = await response.json();
    notifyElapsedCommentFailure(payload, request.url);
  }
  if (!isRecord(payload)) {
    return {
      posted: false,
      error: 'unexpected response shape',
      rateLimitResetAt: null,
    };
  }
  if (payload.ok === false) {
    return {
      posted: false,
      error:
        typeof payload.error === 'string' ? payload.error : 'upstream error',
      rateLimitResetAt:
        typeof payload.rateLimitResetAt === 'string'
          ? payload.rateLimitResetAt
          : null,
    };
  }
  if (payload.ok === true && payload.queued === true) {
    return {
      posted: true,
      comment: {
        id: 0,
        author: '',
        body: request.body,
        createdAt: new Date().toISOString(),
      },
    };
  }
  if (!isRecord(payload.comment)) {
    return {
      posted: false,
      error: 'comment was not returned',
      rateLimitResetAt: null,
    };
  }
  return { posted: true, comment: parseCommentRecord(payload.comment) };
};

export const ATTACHMENT_UPLOAD_OPERATION_PATH = '/api/upload';
export const ATTACHMENT_UPLOAD_BROWSER_ABORT_MS = 360000;

export type ConsoleAttachmentUploadBatchRequest = {
  pjcode: string;
  url: string;
  files: { fileName: string; contentBase64: string }[];
};

export type ConsoleAttachmentUploadSingleRequest = {
  pjcode: string;
  url: string;
  fileName: string;
  contentBase64: string;
};

export const encodeAttachmentContent = (bytes: Uint8Array): string => {
  let binary = '';
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary);
};

export class ConsoleAttachmentPermanentFailureError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConsoleAttachmentPermanentFailureError';
  }
}

export class ConsoleAttachmentTransientFailureError extends Error {
  readonly rateLimited: boolean;
  readonly retryNotBeforeEpochMs: number | null;
  readonly hasPermanentFailure: boolean;

  constructor(
    message: string,
    options: {
      rateLimited: boolean;
      retryNotBeforeEpochMs: number | null;
      hasPermanentFailure?: boolean;
    },
  ) {
    super(message);
    this.name = 'ConsoleAttachmentTransientFailureError';
    this.rateLimited = options.rateLimited;
    this.retryNotBeforeEpochMs = options.retryNotBeforeEpochMs;
    this.hasPermanentFailure = options.hasPermanentFailure ?? false;
  }
}

export const attachmentMarkdownFromResult = (raw: string): string => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return raw;
  }
  if (!Array.isArray(parsed)) {
    return raw;
  }
  const element: unknown = parsed[0];
  if (
    isRecord(element) &&
    element.status === 'uploaded' &&
    typeof element.markdown === 'string'
  ) {
    return element.markdown;
  }
  const reason =
    isRecord(element) && typeof element.error === 'string'
      ? element.error
      : 'failed to upload file';
  if (isRecord(element) && element.permanent === true) {
    throw new ConsoleAttachmentPermanentFailureError(reason);
  }
  throw new ConsoleAttachmentTransientFailureError(reason, {
    rateLimited: isRecord(element) && element.rateLimited === true,
    retryNotBeforeEpochMs:
      isRecord(element) && typeof element.retryNotBeforeEpochMs === 'number'
        ? element.retryNotBeforeEpochMs
        : null,
  });
};

export function postConsoleAttachment(
  request: ConsoleAttachmentUploadBatchRequest,
): Promise<string>;
export function postConsoleAttachment(
  request: ConsoleAttachmentUploadSingleRequest,
): Promise<string>;
export async function postConsoleAttachment(
  request:
    ConsoleAttachmentUploadBatchRequest | ConsoleAttachmentUploadSingleRequest,
): Promise<string> {
  const controller = new AbortController();
  const timeout = globalThis.setTimeout(
    () => controller.abort(),
    ATTACHMENT_UPLOAD_BROWSER_ABORT_MS,
  );
  const normalizedRequest =
    'files' in request
      ? request
      : {
          ...request,
          files: [
            {
              fileName: request.fileName,
              contentBase64: request.contentBase64,
            },
          ],
        };
  try {
    const response = await fetch(ATTACHMENT_UPLOAD_OPERATION_PATH, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(normalizedRequest),
      signal: controller.signal,
    });
    if (!response.ok) {
      const reason = await readOperationErrorReason(response);
      if (response.status === 400) {
        throw new ConsoleAttachmentPermanentFailureError(reason);
      }
      throw new Error(reason);
    }
    const payload: unknown = await response.json();
    if (isRecord(payload) && typeof payload.markdown === 'string') {
      return payload.markdown;
    }
    if (!isRecord(payload) || !Array.isArray(payload.results)) {
      throw new Error('attachment results were not returned');
    }
    return JSON.stringify(payload.results);
  } catch (error) {
    if (controller.signal.aborted) {
      throw new ConsoleNetworkError('upload timed out');
    }
    throw error;
  } finally {
    globalThis.clearTimeout(timeout);
  }
}

export const ADD_STORY_OPERATION_PATH = '/api/addstory';

export type ConsoleAddStoryRequest = {
  pjcode: string;
  storyName: string;
  color: ConsoleColor;
};

export const postConsoleAddStory = async (
  request: ConsoleAddStoryRequest,
): Promise<WrittenStory[] | null> => {
  const response = await fetch(ADD_STORY_OPERATION_PATH, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(request),
  });
  if (!response.ok) {
    throw new Error(await readOperationErrorReason(response));
  }
  return readStoriesFromWriteResponse(response);
};

export const REVIEW_COMMENT_OPERATION_PATH = '/api/reviewcomment';

export const postConsoleReviewComment = async (
  request: ConsoleReviewCommentRequest,
): Promise<void> => {
  const response = await fetch(REVIEW_COMMENT_OPERATION_PATH, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(request),
  });
  if (!response.ok) {
    throw new Error(await readOperationErrorReason(response));
  }
};

export const CREATE_ISSUE_OPERATION_PATH = '/api/createissue';

export type ConsoleCreateIssueRequest = {
  pjcode: string;
  title: string;
  storyName: string;
  nameWithOwner: string;
  actionId: string;
  agentOptionId?: string | null;
  body?: string | null;
  referenceUrl?: string | null;
  enqueuedAgeMs?: number;
};

export const STORY_COLOR_OPERATION_PATH = '/api/storycolor';

export type ConsoleStoryColorRequest = {
  pjcode: string;
  storyOptionId: string;
  newColor: ConsoleColor;
  nameWithOwner: string;
};

export type WrittenStory = { id: string; name: string; color: string };

const readStoriesFromWriteResponse = async (
  response: Response,
): Promise<WrittenStory[] | null> => {
  const payload: unknown = await response.json();
  if (!isRecord(payload) || !Array.isArray(payload.stories)) {
    return null;
  }
  return payload.stories.filter(isRecord).map((s) => ({
    id: getString(s.id),
    name: getString(s.name),
    color: getString(s.color),
  }));
};

export const postConsoleStoryColor = async (
  request: ConsoleStoryColorRequest,
): Promise<WrittenStory[] | null> => {
  const response = await fetch(STORY_COLOR_OPERATION_PATH, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(request),
  });
  if (!response.ok) {
    throw new Error(await readOperationErrorReason(response));
  }
  return readStoriesFromWriteResponse(response);
};

export const postConsoleCreateIssue = async (
  request: ConsoleCreateIssueRequest,
): Promise<
  { httpStatus: number; body: unknown; serverVersion?: string | null } | string
> => {
  const requestBody =
    typeof request.actionId === 'string' && request.actionId.length > 0
      ? { ...request, acceptsInProgress: true }
      : request;
  const response =
    typeof request.actionId === 'string' &&
    acceptedConsoleActionIds.has(request.actionId)
      ? null
      : await fetch(CREATE_ISSUE_OPERATION_PATH, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(requestBody),
        });
  const httpStatus =
    response === null ? 200 : response.status || (response.ok ? 200 : 500);
  const raw =
    response === null
      ? JSON.stringify({
          ok: true,
          state: 'in_progress',
          actionId: request.actionId,
        })
      : response.ok
        ? await readOperationSuccessRawBody(response)
        : await readOperationRawBody(response);
  const serverVersion =
    response === null ? null : readConsoleServerVersion(response);
  const serverVersionFields = serverVersion === null ? {} : { serverVersion };
  let body: unknown;
  try {
    body = JSON.parse(raw) as unknown;
  } catch {
    return {
      httpStatus,
      body: {
        ok: false,
        error: raw.trim().length === 0 ? `HTTP ${httpStatus}` : raw.trim(),
      },
      ...serverVersionFields,
    };
  }
  if (
    response?.ok !== false &&
    isRecord(body) &&
    body.state === 'in_progress' &&
    typeof body.actionId === 'string'
  ) {
    announceConsoleActionAccepted(body.actionId);
    const statusBody = await waitForConsoleActionStatus(body.actionId);
    if (statusBody.state === 'completed') {
      return {
        httpStatus: statusBody.statusCode,
        body: statusBody.result,
        ...serverVersionFields,
      };
    }
    if (statusBody.state === 'failed') {
      return {
        httpStatus: statusBody.statusCode,
        body: statusBody.result ?? { ok: false, error: statusBody.error },
        ...serverVersionFields,
      };
    }
  }
  return { httpStatus, body, ...serverVersionFields };
};

export const REORDER_STORY_OPERATION_PATH = '/api/reorderstory';

export type ConsoleReorderStoryRequest = {
  pjcode: string;
  storyOptionId: string;
  direction: 'up' | 'down';
  targetStoryOptionId?: string;
  actionId?: string;
  acceptsInProgress?: boolean;
};

export const postConsoleReorderStory = async (
  request: ConsoleReorderStoryRequest,
): Promise<WrittenStory[] | null> => {
  const response = await fetch(REORDER_STORY_OPERATION_PATH, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(request),
  });
  if (!response.ok) {
    throw new Error(await readOperationErrorReason(response));
  }
  return readStoriesFromWriteResponse(response);
};

export const SORT_STORIES_BY_COLOR_OPERATION_PATH = '/api/sortstoriesbycolor';

export type ConsoleSortStoriesByColorRequest = {
  pjcode: string;
};

export const postConsoleSortStoriesByColor = async (
  request: ConsoleSortStoriesByColorRequest,
): Promise<WrittenStory[] | null> => {
  const response = await fetch(SORT_STORIES_BY_COLOR_OPERATION_PATH, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(request),
  });
  if (!response.ok) {
    throw new Error(await readOperationErrorReason(response));
  }
  return readStoriesFromWriteResponse(response);
};

export const DELETE_ALL_COMMENTS_OPERATION_PATH = '/api/deleteallcomments';

export type ConsoleDeleteAllCommentsRequest = {
  issueUrl: string;
  seenCommentIds?: number[];
  actionId?: string;
};

export const postConsoleDeleteAllComments = async (
  request: ConsoleDeleteAllCommentsRequest,
): Promise<void> => {
  if (typeof request.actionId === 'string' && request.actionId.length > 0) {
    await postConsoleOperation(DELETE_ALL_COMMENTS_OPERATION_PATH, request);
    return;
  }
  const response = await fetch(DELETE_ALL_COMMENTS_OPERATION_PATH, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(request),
  });
  if (!response.ok) {
    throw new Error(await readOperationErrorReason(response));
  }
};

export const DELETE_STORY_OPERATION_PATH = '/api/deletestory';

export type ConsoleDeleteStoryRequest = {
  pjcode: string;
  storyOptionId: string;
};

export const postConsoleDeleteStory = async (
  request: ConsoleDeleteStoryRequest,
): Promise<WrittenStory[] | null> => {
  const response = await fetch(DELETE_STORY_OPERATION_PATH, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(request),
  });
  if (!response.ok) {
    throw new Error(await readOperationErrorReason(response));
  }
  return readStoriesFromWriteResponse(response);
};

export const STORY_RENAME_OPERATION_PATH = '/api/renamestory';

export type ConsoleRenameStoryRequest = {
  pjcode: string;
  storyOptionId: string;
  newName: string;
};

export const postConsoleStoryRename = async (
  request: ConsoleRenameStoryRequest,
): Promise<WrittenStory[] | null> => {
  const response = await fetch(STORY_RENAME_OPERATION_PATH, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(request),
  });
  if (!response.ok) {
    throw new Error(await readOperationErrorReason(response));
  }
  return readStoriesFromWriteResponse(response);
};

export const UPDATE_STORY_DESCRIPTION_PATH = '/api/storydescription';

export type ConsoleUpdateStoryDescriptionRequest = {
  pjcode: string;
  storyOptionId: string;
  description: string;
};

export const postConsoleUpdateStoryDescription = async (
  request: ConsoleUpdateStoryDescriptionRequest,
): Promise<WrittenStory[] | null> => {
  const response = await fetch(UPDATE_STORY_DESCRIPTION_PATH, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(request),
  });
  if (!response.ok) {
    throw new Error(await readOperationErrorReason(response));
  }
  return readStoriesFromWriteResponse(response);
};

export type ProjectActionableCounts = {
  todoByHumanCounts: Record<string, number>;
  awaitingOwnerCounts: Record<string, number>;
  errors?: Record<string, string>;
};

export type ProjectListResponse = {
  pjcodes: string[];
  projectUrls: Record<string, string> | null;
  fleetTaskCreateUrl: string | null;
  nameWithOwnerByPjcode: Record<string, string> | null;
  disabledPjcodes: string[];
  workflowStoryEntries: ConsoleStoryEntry[] | null;
  workflowAgentOptions: ConsoleFieldOption[] | null;
  actionableCounts: ProjectActionableCounts | null;
  webPushVapidPublicKey?: string;
};

export const saveConsoleWebPushSubscription = async (
  subscription: PushSubscriptionJSON,
): Promise<void> => {
  const response = await fetch('/api/web-push-subscriptions', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(subscription),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
};

const parseStringRecord = (value: unknown): Record<string, string> | null => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return null;
  }
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>).filter(
      (entry): entry is [string, string] => typeof entry[1] === 'string',
    ),
  );
};

const parseNumberRecord = (value: unknown): Record<string, number> | null => {
  if (!isRecord(value)) {
    return null;
  }
  return Object.fromEntries(
    Object.entries(value).filter(
      (entry): entry is [string, number] => typeof entry[1] === 'number',
    ),
  );
};

const parseProjectActionableCounts = (
  value: unknown,
): ProjectActionableCounts | null => {
  if (!isRecord(value)) {
    return null;
  }
  const todoByHumanCounts = parseNumberRecord(value.todoByHumanCounts);
  const awaitingOwnerCounts = parseNumberRecord(value.awaitingOwnerCounts);
  const errors = parseStringRecord(value.errors) ?? {};
  if (todoByHumanCounts === null || awaitingOwnerCounts === null) {
    return null;
  }
  return {
    todoByHumanCounts,
    awaitingOwnerCounts,
    ...(Object.keys(errors).length > 0 ? { errors } : {}),
  };
};

const parseWorkflowStoryEntries = (
  value: unknown,
): ConsoleStoryEntry[] | null =>
  Array.isArray(value)
    ? (value.filter(isRecord) as unknown as ConsoleStoryEntry[])
    : null;

const parseWorkflowAgentOptions = (
  value: unknown,
): ConsoleFieldOption[] | null =>
  Array.isArray(value)
    ? (value.filter(isRecord) as unknown as ConsoleFieldOption[])
    : null;

export const fetchProjectList = async (): Promise<ProjectListResponse> => {
  const payload: unknown = await readJsonWithLocalCopy(
    '/api/projects',
    async () => {
      const response = await fetchResponseOrNetworkError('/api/projects');
      if (!response.ok) {
        if (UPSTREAM_UNAVAILABLE_STATUSES.includes(response.status)) {
          throw new ConsoleUpstreamUnavailableError(
            `HTTP ${response.status}`,
            response.status,
          );
        }
        throw new Error(`HTTP ${response.status}`);
      }
      return response.json();
    },
  );
  if (
    payload === null ||
    typeof payload !== 'object' ||
    Array.isArray(payload)
  ) {
    return {
      pjcodes: [],
      projectUrls: null,
      fleetTaskCreateUrl: null,
      nameWithOwnerByPjcode: null,
      disabledPjcodes: [],
      workflowStoryEntries: null,
      workflowAgentOptions: null,
      actionableCounts: null,
    };
  }
  const record = payload as Record<string, unknown>;
  const pjcodes = Array.isArray(record.pjcodes)
    ? record.pjcodes.filter(
        (entry): entry is string => typeof entry === 'string',
      )
    : [];
  const projectUrls = parseStringRecord(record.projectUrls);
  const fleetTaskCreateUrl =
    typeof record.fleetTaskCreateUrl === 'string'
      ? record.fleetTaskCreateUrl
      : null;
  const nameWithOwnerByPjcode = parseStringRecord(record.nameWithOwnerByPjcode);
  const disabledPjcodes = Array.isArray(record.disabledPjcodes)
    ? record.disabledPjcodes.filter(
        (entry): entry is string => typeof entry === 'string',
      )
    : [];
  const workflowStoryEntries = parseWorkflowStoryEntries(
    record.workflowStoryEntries,
  );
  const workflowAgentOptions = parseWorkflowAgentOptions(
    record.workflowAgentOptions,
  );
  const actionableCounts = parseProjectActionableCounts(
    record.actionableCounts,
  );
  return {
    pjcodes,
    projectUrls,
    fleetTaskCreateUrl,
    nameWithOwnerByPjcode,
    disabledPjcodes,
    workflowStoryEntries,
    workflowAgentOptions,
    actionableCounts,
    ...(typeof record.webPushVapidPublicKey === 'string'
      ? { webPushVapidPublicKey: record.webPushVapidPublicKey }
      : {}),
  };
};

export const PROJECT_README_CONFIG_PATH = '/api/projectreadmeconfig';

const projectSettingsReadCountByPjcode = new Map<string, number>();

export const fetchProjectReadmeConfig = async (
  pjcode: string,
): Promise<{ maximumPreparingIssuesCount: number | null }> => {
  const url = `${PROJECT_README_CONFIG_PATH}?pjcode=${encodeURIComponent(pjcode)}`;
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(await readOperationErrorReason(response));
  }
  const payload: unknown = await response.json();
  const count =
    isRecord(payload) && typeof payload.maximumPreparingIssuesCount === 'number'
      ? payload.maximumPreparingIssuesCount
      : null;
  if (count === null) {
    projectSettingsReadCountByPjcode.delete(pjcode);
  } else {
    projectSettingsReadCountByPjcode.set(pjcode, count);
  }
  return { maximumPreparingIssuesCount: count };
};

export const ISSUE_RENAME_OPERATION_PATH = '/api/renameissue';

export type ConsoleIssueRenameRequest = {
  actionId?: string;
  issueUrl: string;
  newTitle: string;
  seenTitle?: string;
};

export const postConsoleIssueRename = async (
  request: ConsoleIssueRenameRequest,
): Promise<void> => {
  if (typeof request.actionId === 'string' && request.actionId.length > 0) {
    await postConsoleOperation(ISSUE_RENAME_OPERATION_PATH, request);
    return;
  }
  const response = await fetch(ISSUE_RENAME_OPERATION_PATH, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(request),
  });
  if (!response.ok) {
    throw new Error(await readOperationErrorReason(response));
  }
};

export const ISSUE_BODY_UPDATE_OPERATION_PATH = '/api/issuebody';

export type ConsoleIssueBodyUpdateRequest = {
  issueUrl: string;
  body: string;
  seenBody?: string;
};

export const postConsoleIssueBodyUpdate = async (
  request: ConsoleIssueBodyUpdateRequest,
): Promise<void> => {
  const response = await fetch(ISSUE_BODY_UPDATE_OPERATION_PATH, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(request),
  });
  if (!response.ok) {
    throw new Error(await readOperationErrorReason(response));
  }
};

export const ISSUE_COMMENT_BODY_UPDATE_OPERATION_PATH = '/api/issuecommentbody';

export type ConsoleIssueCommentBodyUpdateRequest = {
  issueUrl: string;
  commentId: number;
  body: string;
  seenCommentBody?: string;
};

export const postConsoleIssueCommentBodyUpdate = async (
  request: ConsoleIssueCommentBodyUpdateRequest,
): Promise<void> => {
  const response = await fetch(ISSUE_COMMENT_BODY_UPDATE_OPERATION_PATH, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(request),
  });
  if (!response.ok) {
    throw new Error(await readOperationErrorReason(response));
  }
};

export const SET_DEPENDED_ISSUE_URL_OPERATION_PATH = '/api/setdependedissueurl';

export type ConsoleSetDependedIssueUrlRequest = {
  actionId?: string;
  pjcode: string;
  issueUrl: string;
  dependedIssueUrl: string;
  projectItemId?: string;
  replaceExisting?: boolean;
};

export const postConsoleSetDependedIssueUrl = async (
  request: ConsoleSetDependedIssueUrlRequest,
): Promise<void> => {
  if (typeof request.actionId === 'string' && request.actionId.length > 0) {
    await postConsoleOperation(SET_DEPENDED_ISSUE_URL_OPERATION_PATH, request);
    return;
  }
  const response = await fetch(SET_DEPENDED_ISSUE_URL_OPERATION_PATH, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(request),
  });
  if (!response.ok) {
    throw new Error(await readOperationErrorReason(response));
  }
};

export const PROJECT_SETTINGS_OPERATION_PATH = '/api/projectsettings';

export type ConsoleProjectSettingsRequest = {
  pjcode: string;
  maximumPreparingIssuesCount: number;
  seenMaximumPreparingIssuesCount?: number;
};

export const postProjectMaxPreparingUpdate = async (
  request: ConsoleProjectSettingsRequest,
): Promise<void> => {
  const seenCount = projectSettingsReadCountByPjcode.get(request.pjcode);
  const response = await fetch(PROJECT_SETTINGS_OPERATION_PATH, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(
      seenCount === undefined
        ? request
        : { ...request, seenMaximumPreparingIssuesCount: seenCount },
    ),
  });
  if (!response.ok) {
    throw new Error(await readOperationErrorReason(response));
  }
  projectSettingsReadCountByPjcode.set(
    request.pjcode,
    request.maximumPreparingIssuesCount,
  );
};

export type ConsoleUnwrittenOperation = {
  id: string;
  issueUrl: string | null;
  acceptedAt: string;
  failed?: boolean;
};

export const fetchConsoleUnwrittenOperations = async (): Promise<
  ConsoleUnwrittenOperation[]
> => {
  const response = await fetch('/api/unwritten');
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const body: unknown = await response.json();
  if (
    !isRecord(body) ||
    !Array.isArray(body.operations) ||
    !body.operations.every(
      (item: unknown): item is ConsoleUnwrittenOperation =>
        isRecord(item) &&
        typeof item.id === 'string' &&
        (item.issueUrl === null || typeof item.issueUrl === 'string') &&
        typeof item.acceptedAt === 'string' &&
        (item.failed === undefined || typeof item.failed === 'boolean'),
    )
  ) {
    throw new Error('Invalid unwritten operations response');
  }
  return body.operations.map((item) => ({
    ...item,
    failed: item.failed ?? false,
  }));
};
