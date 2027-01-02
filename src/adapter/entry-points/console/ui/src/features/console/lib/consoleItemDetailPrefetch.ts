import { prefetchAttachmentKinds } from '../hooks/useAttachmentKinds';
import type { ConsoleTabName } from '../logic/types';
import {
  buildAttachmentMediaUrl,
  collectBareAttachmentUrls,
  readStoredVideoAttachmentKind,
} from './attachmentMedia';
import {
  CONSOLE_SERVER_REACHABLE_EVENT,
  type ConsoleApiClient,
  ConsoleNetworkError,
  ConsoleUpstreamUnavailableError,
  createConsoleApiClient,
  hasLocalItemDetailCopy,
  hasLocalItemEssentialsCopy,
  readLocalItemDetailCopies,
  readLocalItemMarkdownSources,
  storeLocalItemDetailCopies,
} from './consoleApi';
import { takeConsoleDetailDelivered } from './consoleDetailSync';
import {
  sharedConsoleImagePrefetcher,
  sharedConsoleImageUrlMemo,
} from './consoleImagePrefetch';
import type { ImageUrlMemo } from './consoleImageUrlMemo';
import {
  readConsoleItemDetailMemory,
  seedConsoleItemDetailBodyMemory,
  seedConsoleItemDetailMemory,
} from './consoleItemDetailMemory';
import { itemDetailLoadsRelatedPullRequests } from './consoleItemDetailResources';
import {
  type ConsoleRequestPriorityGate,
  sharedConsoleRequestPriorityGate,
  waitForConsoleForegroundIdle,
} from './consoleRequestPriorityGate';
import { createSliceYield } from './consoleSliceYield';
import {
  prefetchAttachmentVideos,
  RETAINED_STORED_VIDEO_LIMIT,
  retainStoredVideo,
} from './consoleVideoPrefetch';
import { buildImageProxyUrl } from './imageProxy';
import { yieldToMainThread } from './yieldToMainThread';

export const CONSOLE_ITEM_DETAIL_PREFETCH_CONCURRENCY = 4;
const SIGNATURE_STORAGE_KEY = 'console-item-detail-signatures';
const ESSENTIALS_SIGNATURE_KEY_PREFIX = 'essentials:';
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const hashText = (text: string): string => {
  let hash = 5381;
  for (let index = 0; index < text.length; index += 1) {
    hash = ((hash << 5) + hash + text.charCodeAt(index)) >>> 0;
  }
  return `${hash.toString(36)}:${text.length}`;
};

export const listItemChangeSignature = (
  item: Record<string, unknown>,
): string => {
  if (typeof item.updatedAt === 'string') {
    return `updated:${item.updatedAt}`;
  }
  return `fields:${hashText(
    JSON.stringify([
      item.number,
      item.title,
      item.status,
      item.story,
      item.agent,
      item.nextActionDate,
      item.nextActionHour,
      item.labels,
      item.isClosed,
      item.bodyDigest,
      item.commentCount,
      item.lastCommentId,
      item.lastCommentUpdatedAt,
      item.relatedOpenPullRequestUrls,
      item.dependedIssueUrls,
      item.isPr,
    ]),
  )}`;
};

export type ItemDetailPrefetchTarget = {
  url: string;
  isPr: boolean;
  loadsRelatedPullRequests: boolean;
  signature: string;
  priority?: number;
  projectItemId?: string;
};

const ITEM_DETAIL_PREFETCH_PRIORITY_OPEN = 0;
const ITEM_DETAIL_PREFETCH_PRIORITY_ICEBOX = 1;
const ITEM_DETAIL_PREFETCH_PRIORITY_DONE = 2;

const itemDetailPrefetchPriority = (item: Record<string, unknown>): number => {
  if (item.isClosed === true || item.status === 'Done') {
    return ITEM_DETAIL_PREFETCH_PRIORITY_DONE;
  }
  if (item.status === 'Icebox') {
    return ITEM_DETAIL_PREFETCH_PRIORITY_ICEBOX;
  }
  return ITEM_DETAIL_PREFETCH_PRIORITY_OPEN;
};

export const itemDetailTargetsFromListPayload = (
  payload: unknown,
  tab: ConsoleTabName | null = null,
): ItemDetailPrefetchTarget[] => {
  if (!isRecord(payload)) {
    return [];
  }
  const items = [
    ...(Array.isArray(payload.items) ? payload.items : []),
    ...(Array.isArray(payload.stories)
      ? payload.stories.flatMap((story) =>
          isRecord(story) && Array.isArray(story.items) ? story.items : [],
        )
      : []),
  ];
  const targetedUrls = new Set<string>();
  return items
    .filter(isRecord)
    .filter((item) => typeof item.url === 'string')
    .filter((item) => {
      const url = item.url as string;
      if (targetedUrls.has(url)) {
        return false;
      }
      targetedUrls.add(url);
      return true;
    })
    .map((item) => ({
      url: item.url as string,
      isPr: item.isPr === true,
      loadsRelatedPullRequests: itemDetailLoadsRelatedPullRequests({
        isPr: item.isPr === true,
        relatedOpenPullRequestCount: Array.isArray(
          item.relatedOpenPullRequestUrls,
        )
          ? item.relatedOpenPullRequestUrls.length
          : 0,
        tab,
      }),
      signature: listItemChangeSignature(item),
      priority: itemDetailPrefetchPriority(item),
      ...(typeof item.projectItemId === 'string'
        ? { projectItemId: item.projectItemId }
        : {}),
    }));
};

export type ItemDetailSignatureStore = {
  load: () => Record<string, string>;
  save: (signatures: Record<string, string>) => void;
};

export type ItemDetailPrefetcher = {
  enqueue: (targets: ItemDetailPrefetchTarget[]) => Promise<void>;
  warmStored: (targets: ItemDetailPrefetchTarget[]) => Promise<void>;
  pause: () => void;
  resume: () => void;
  resumeAfterNetworkFailure: () => void;
  flush: () => void;
  pendingCount: () => number;
};

const isUnreachable = (cause: unknown): boolean =>
  cause instanceof ConsoleNetworkError ||
  cause instanceof ConsoleUpstreamUnavailableError;

type ItemDetailPrefetchStage = 'essentials' | 'remainder';

let crossReferenceFetchQueue = Promise.resolve();

const fetchCrossReferencesAfterImages = (
  client: ConsoleApiClient,
  target: ItemDetailPrefetchTarget,
  signal?: AbortSignal,
  onNetworkFailure?: () => void,
  attempt = 0,
): void => {
  const fetchCrossReferences = async (): Promise<void> => {
    await Promise.race([
      sharedConsoleImagePrefetcher.whenIdle(),
      new Promise<void>((resolve) => setTimeout(resolve, 1000)),
    ]);
    if (signal === undefined) {
      await client.fetchCrossReferences(target.url);
    } else {
      await client.fetchCrossReferences(target.url, signal);
    }
  };
  const queuedFetch = crossReferenceFetchQueue.then(
    fetchCrossReferences,
    fetchCrossReferences,
  );
  crossReferenceFetchQueue = queuedFetch.then(
    () => undefined,
    () => undefined,
  );
  void queuedFetch.catch((cause: unknown) => {
    if (
      signal?.aborted &&
      cause instanceof Error &&
      cause.name === 'AbortError'
    ) {
      return;
    }
    if (isUnreachable(cause)) onNetworkFailure?.();
    console.warn(
      `Failed to prefetch cross-references for ${target.url}; the previous copy is kept:`,
      cause,
    );
    if (attempt + 1 < MAX_PREFETCH_ATTEMPTS) {
      setTimeout(
        () =>
          fetchCrossReferencesAfterImages(
            client,
            target,
            signal,
            onNetworkFailure,
            attempt + 1,
          ),
        DETAIL_NETWORK_RETRY_BASE_MS,
      );
    }
  });
};

const ESSENTIALS_REQUEST_COUNT = 2;
const SYNCHRONOUS_SLICE_BUDGET_MS = 16;
const ENQUEUE_SLICE_BUDGET_MS = 40;
const MAX_PREFETCH_ATTEMPTS = 3;
const DETAIL_NETWORK_RETRY_BASE_MS = 1000;
const DETAIL_NETWORK_RETRY_MAX_MS = 8000;
const DETAIL_NETWORK_FAILURE_LIMIT = 10;
const RECONNECT_RETRY_LIMIT = 3;

const fetchItemEssentials = async (
  client: ConsoleApiClient,
  target: ItemDetailPrefetchTarget,
  onMarkdownFetched?: (itemUrl: string, markdownSources: string[]) => void,
  signal?: AbortSignal,
  onNetworkFetched?: () => void,
): Promise<void> => {
  let fetchedAsOf: number | undefined;
  const onNetworkSource = (_value: unknown, asOf?: number): void => {
    if (asOf !== undefined) {
      fetchedAsOf = Math.max(fetchedAsOf ?? asOf, asOf);
    }
  };
  const [body, comments] = await Promise.all([
    signal === undefined
      ? client.fetchItemBody(target.url, undefined, onNetworkSource)
      : client.fetchItemBody(target.url, signal, onNetworkSource),
    signal === undefined
      ? client.fetchComments(target.url, undefined, onNetworkSource)
      : client.fetchComments(target.url, signal, onNetworkSource),
  ]);
  onNetworkFetched?.();
  const asOf = fetchedAsOf;
  await storeLocalItemDetailCopies(target.url, body, comments, asOf);
  seedConsoleItemDetailMemory(target.url, body, comments, asOf);
  if (onMarkdownFetched !== undefined) {
    try {
      onMarkdownFetched(target.url, [
        body,
        ...comments.map((comment) => comment.body),
      ]);
    } catch (cause: unknown) {
      console.warn(`Failed to prefetch images for ${target.url}:`, cause);
    }
  }
};

const fetchItemRemainder = async (
  client: ConsoleApiClient,
  target: ItemDetailPrefetchTarget,
  onMarkdownFetched?: (itemUrl: string, markdownSources: string[]) => void,
  signal?: AbortSignal,
  onNetworkFailure?: () => void,
): Promise<void> => {
  if (signal === undefined) {
    await client.fetchIssueState(target.url);
  } else {
    await client.fetchIssueState(target.url, signal);
  }
  if (target.isPr) {
    if (signal === undefined) {
      await client.fetchPrFiles(target.url);
      await client.fetchPrCommits(target.url);
      await client.fetchPullRequestStatus(target.url);
    } else {
      await client.fetchPrFiles(target.url, signal);
      await client.fetchPrCommits(target.url, signal);
      await client.fetchPullRequestStatus(target.url, signal);
    }
  }
  if (!target.loadsRelatedPullRequests) {
    fetchCrossReferencesAfterImages(client, target, signal, onNetworkFailure);
    return;
  }
  const relatedPullRequests =
    signal === undefined
      ? await client.fetchRelatedPrs(target.url)
      : await client.fetchRelatedPrs(target.url, signal);
  if (onMarkdownFetched !== undefined && relatedPullRequests.length > 0) {
    try {
      onMarkdownFetched(
        target.url,
        relatedPullRequests.map(
          (relatedPullRequest) => relatedPullRequest.summary?.body ?? '',
        ),
      );
    } catch (cause: unknown) {
      console.warn(
        `Failed to prefetch related PR images for ${target.url}:`,
        cause,
      );
    }
  }
  for (const relatedPullRequest of relatedPullRequests) {
    if (signal === undefined) {
      await client.fetchPrFiles(relatedPullRequest.url);
      await client.fetchPrCommits(relatedPullRequest.url);
    } else {
      await client.fetchPrFiles(relatedPullRequest.url, signal);
      await client.fetchPrCommits(relatedPullRequest.url, signal);
    }
  }
  fetchCrossReferencesAfterImages(client, target, signal, onNetworkFailure);
};

export const createItemDetailPrefetcher = (options: {
  client: ConsoleApiClient;
  signatureStore: ItemDetailSignatureStore;
  hasLocalCopy: (target: ItemDetailPrefetchTarget) => Promise<boolean>;
  hasLocalEssentialsCopy?: (
    target: ItemDetailPrefetchTarget,
  ) => Promise<boolean>;
  retryFailedImages?: () => void;
  concurrency: number;
  onNetworkFailure: () => void;
  onMarkdownFetched?: (itemUrl: string, markdownSources: string[]) => void;
  onOpenItemMarkdownFetched?: (
    itemUrl: string,
    markdownSources: string[],
  ) => void;
  readLocalMarkdownSources?: (
    target: ItemDetailPrefetchTarget,
  ) => Promise<string[] | null>;
  gate?: ConsoleRequestPriorityGate;
  yieldIfSliceExhausted?: () => Promise<void>;
  imageUrlMemo?: ImageUrlMemo;
  takeSyncDeliveredDetail?: (projectItemId: string) => boolean;
}): ItemDetailPrefetcher => {
  const {
    client,
    signatureStore,
    hasLocalCopy,
    hasLocalEssentialsCopy = async () => false,
    retryFailedImages = () => {},
    concurrency,
    onNetworkFailure,
    onMarkdownFetched,
    onOpenItemMarkdownFetched,
    readLocalMarkdownSources,
    gate,
    yieldIfSliceExhausted: configuredYieldIfSliceExhausted,
    imageUrlMemo = sharedConsoleImageUrlMemo,
    takeSyncDeliveredDetail = () => false,
  } = options;
  const yieldIfSliceExhausted =
    configuredYieldIfSliceExhausted ??
    createSliceYield({
      budgetMs: SYNCHRONOUS_SLICE_BUDGET_MS,
      now: () => performance.now(),
      yieldNow: yieldToMainThread,
    });
  const queues: Record<ItemDetailPrefetchStage, ItemDetailPrefetchTarget[]> = {
    essentials: [],
    remainder: [],
  };
  const queuedUrls = new Set<string>();
  const processedSignatures = new Map<string, string>();
  const relatedPullRequestFollowUps = new Map<
    string,
    ItemDetailPrefetchTarget
  >();
  /** The target each item is fetching right now, so an update can be compared with it. */
  const startedTargets = new Map<string, ItemDetailPrefetchTarget>();
  const failedAttempts = new Map<string, number>();
  const headRequeues = new Set<string>();
  const active = new Map<
    string,
    {
      target: ItemDetailPrefetchTarget;
      stage: ItemDetailPrefetchStage;
      controller: AbortController;
      release: () => void;
      storePending: boolean;
    }
  >();
  let inFlight = 0;
  let inFlightWeight = 0;
  let deliveredMarkdownCount = 0;
  const weightOf = (stage: ItemDetailPrefetchStage): number =>
    stage === 'essentials'
      ? Math.min(ESSENTIALS_REQUEST_COUNT, concurrency)
      : 1;
  let paused = false;
  let networkPaused = false;
  let networkRetryTimer: ReturnType<typeof setTimeout> | undefined;
  let networkRetryFailures = 0;
  const networkFailureCounts = new Map<string, number>();
  const deferredNetworkTargets = new Map<
    string,
    {
      target: ItemDetailPrefetchTarget;
      stage: ItemDetailPrefetchStage;
      cause: unknown;
    }
  >();
  const reconnectRetryCounts = new Map<string, number>();
  const signatures = signatureStore.load();
  let completedSinceSave = 0;

  const saveSignatures = (): void => {
    signatureStore.save({ ...signatures });
    completedSinceSave = 0;
  };

  const resumeAfterNetworkFailure = (): void => {
    if (!networkPaused) return;
    networkPaused = false;
    paused = false;
    networkRetryFailures = 0;
    if (networkRetryTimer !== undefined) {
      clearTimeout(networkRetryTimer);
      networkRetryTimer = undefined;
    }
    for (const [url, deferred] of deferredNetworkTargets) {
      const retryCount = reconnectRetryCounts.get(url) ?? 0;
      if (retryCount >= RECONNECT_RETRY_LIMIT) {
        deferredNetworkTargets.delete(url);
        abandonTarget(deferred.target, deferred.cause);
        continue;
      }
      reconnectRetryCounts.set(url, retryCount + 1);
      deferredNetworkTargets.delete(url);
      if (deferred.stage === 'essentials') {
        enqueueEssentials(deferred.target);
      } else {
        queues[deferred.stage].push(deferred.target);
      }
    }
    pump();
  };

  const scheduleNetworkRetry = (): void => {
    if (networkRetryTimer !== undefined) return;
    const delay = Math.min(
      DETAIL_NETWORK_RETRY_MAX_MS,
      DETAIL_NETWORK_RETRY_BASE_MS * 2 ** networkRetryFailures,
    );
    networkRetryFailures += 1;
    networkRetryTimer = setTimeout(() => {
      networkRetryTimer = undefined;
      if (!networkPaused) return;
      networkPaused = false;
      paused = false;
      for (const [url, deferred] of deferredNetworkTargets) {
        const retryCount = reconnectRetryCounts.get(url) ?? 0;
        if (retryCount >= RECONNECT_RETRY_LIMIT) {
          deferredNetworkTargets.delete(url);
          abandonTarget(deferred.target, deferred.cause);
          continue;
        }
        reconnectRetryCounts.set(url, retryCount + 1);
        deferredNetworkTargets.delete(url);
        if (deferred.stage === 'essentials') {
          enqueueEssentials(deferred.target);
        } else {
          queues[deferred.stage].push(deferred.target);
        }
      }
      pump();
    }, delay);
  };

  const enqueueEssentials = (target: ItemDetailPrefetchTarget): void => {
    const targetPriority =
      target.priority ?? ITEM_DETAIL_PREFETCH_PRIORITY_OPEN;
    let insertionIndex = queues.essentials.length;
    for (let index = queues.essentials.length - 1; index >= 0; index -= 1) {
      const queuedPriority =
        queues.essentials[index].priority ?? ITEM_DETAIL_PREFETCH_PRIORITY_OPEN;
      if (queuedPriority <= targetPriority) {
        insertionIndex = index + 1;
        break;
      }
      insertionIndex = index;
    }
    queues.essentials.splice(insertionIndex, 0, target);
  };

  const abandonTarget = (
    target: ItemDetailPrefetchTarget,
    cause: unknown,
  ): void => {
    failedAttempts.delete(target.url);
    queuedUrls.delete(target.url);
    relatedPullRequestFollowUps.delete(target.url);
    processedSignatures.delete(target.url);
    console.warn(
      `Failed to prefetch the detail of ${target.url}; the previous copy is kept:`,
      cause,
    );
  };

  /** The sync already wrote this item's detail to the device; only the marks advance. */
  const completeSyncDeliveredTarget = (
    target: ItemDetailPrefetchTarget,
  ): void => {
    processedSignatures.set(target.url, target.signature);
    signatures[target.url] = target.signature;
    signatures[ESSENTIALS_SIGNATURE_KEY_PREFIX + target.url] = target.signature;
    failedAttempts.delete(target.url);
    completedSinceSave += 1;
    if (completedSinceSave >= 25) saveSignatures();
    queuedUrls.delete(target.url);
  };

  /** Puts an essentials target before the waiting targets of the same or a lower priority. */
  const insertEssentialsBeforePeers = (
    target: ItemDetailPrefetchTarget,
  ): void => {
    const targetPriority =
      target.priority ?? ITEM_DETAIL_PREFETCH_PRIORITY_OPEN;
    const peerIndex = queues.essentials.findIndex(
      (queued) =>
        (queued.priority ?? ITEM_DETAIL_PREFETCH_PRIORITY_OPEN) >=
        targetPriority,
    );
    queues.essentials.splice(
      peerIndex === -1 ? queues.essentials.length : peerIndex,
      0,
      target,
    );
  };

  /**
   * Replaces a waiting copy of an item whose list entry changed, with the latest
   * marker, and moves it ahead of its peers. Returns false when the item is not waiting.
   */
  const replaceWaitingTarget = (target: ItemDetailPrefetchTarget): boolean => {
    for (const stage of ['essentials', 'remainder'] as const) {
      const index = queues[stage].findIndex(
        (queued) => queued.url === target.url,
      );
      if (index === -1) continue;
      const queued = queues[stage][index];
      if (queued.signature === target.signature) return true;
      queues[stage].splice(index, 1);
      const replacement = {
        ...target,
        loadsRelatedPullRequests:
          queued.loadsRelatedPullRequests || target.loadsRelatedPullRequests,
      };
      insertEssentialsBeforePeers(replacement);
      return true;
    }
    return false;
  };

  /** An item updated while its fetch runs is fetched again once that fetch completes. */
  const requestFetchAfterInFlight = (
    target: ItemDetailPrefetchTarget,
  ): void => {
    const started = startedTargets.get(target.url);
    if (started === undefined || started.signature === target.signature) return;
    const followUp = relatedPullRequestFollowUps.get(target.url);
    relatedPullRequestFollowUps.set(target.url, {
      ...target,
      loadsRelatedPullRequests:
        followUp?.loadsRelatedPullRequests === true ||
        target.loadsRelatedPullRequests,
    });
  };

  const runTarget = async (
    target: ItemDetailPrefetchTarget,
    stage: ItemDetailPrefetchStage,
    signal?: AbortSignal,
    onNetworkFetched?: () => void,
  ): Promise<void> => {
    if (
      stage === 'essentials' &&
      target.projectItemId !== undefined &&
      !relatedPullRequestFollowUps.has(target.url) &&
      takeSyncDeliveredDetail(target.projectItemId)
    ) {
      completeSyncDeliveredTarget(target);
      return;
    }
    try {
      if (stage === 'essentials') {
        await fetchItemEssentials(
          client,
          target,
          deliverMarkdown(target),
          signal,
          onNetworkFetched,
        );
        networkRetryFailures = 0;
        networkFailureCounts.delete(target.url);
        reconnectRetryCounts.delete(target.url);
        deferredNetworkTargets.delete(target.url);
        processedSignatures.set(target.url, target.signature);
        failedAttempts.delete(target.url);
        signatures[ESSENTIALS_SIGNATURE_KEY_PREFIX + target.url] =
          target.signature;
        completedSinceSave += 1;
        if (completedSinceSave >= 25) saveSignatures();
        queues.remainder.push(target);
        pump();
        await yieldToMainThread();
        return;
      }
      await fetchItemRemainder(
        client,
        target,
        deliverMarkdown(target),
        signal,
        onNetworkFailure,
      );
      networkRetryFailures = 0;
      networkFailureCounts.delete(target.url);
      reconnectRetryCounts.delete(target.url);
      deferredNetworkTargets.delete(target.url);
      signatures[target.url] = target.signature;
      failedAttempts.delete(target.url);
      completedSinceSave += 1;
      if (completedSinceSave >= 25) saveSignatures();
      const followUp = relatedPullRequestFollowUps.get(target.url);
      if (followUp !== undefined) {
        relatedPullRequestFollowUps.delete(target.url);
        enqueueEssentials(followUp);
        return;
      }
      queuedUrls.delete(target.url);
    } catch (cause: unknown) {
      if (isUnreachable(cause)) {
        const failures = (networkFailureCounts.get(target.url) ?? 0) + 1;
        networkFailureCounts.set(target.url, failures);
        if (failures >= DETAIL_NETWORK_FAILURE_LIMIT) {
          networkFailureCounts.delete(target.url);
          deferredNetworkTargets.set(target.url, { target, stage, cause });
          networkPaused = true;
          if (!paused) {
            paused = true;
            onNetworkFailure();
          }
          scheduleNetworkRetry();
          return;
        }
        queues[stage].push(target);
        networkPaused = true;
        if (!paused) {
          paused = true;
          onNetworkFailure();
        }
        scheduleNetworkRetry();
        return;
      }
      if (
        signal?.aborted &&
        cause instanceof Error &&
        cause.name === 'AbortError'
      ) {
        return;
      }
      const attempts = (failedAttempts.get(target.url) ?? 0) + 1;
      failedAttempts.set(target.url, attempts);
      if (attempts < MAX_PREFETCH_ATTEMPTS) {
        if (stage === 'essentials') {
          enqueueEssentials(target);
        } else {
          queues[stage].push(target);
        }
        return;
      }
      abandonTarget(target, cause);
    }
  };

  let nextLowPriority = ITEM_DETAIL_PREFETCH_PRIORITY_ICEBOX;

  const takeEssentialTarget = (): ItemDetailPrefetchTarget | undefined => {
    const head = queues.essentials[0];
    if (head !== undefined && headRequeues.has(head.url)) {
      headRequeues.delete(head.url);
      return queues.essentials.shift();
    }
    const openIndex = queues.essentials.findIndex(
      (target) =>
        (target.priority ?? ITEM_DETAIL_PREFETCH_PRIORITY_OPEN) ===
        ITEM_DETAIL_PREFETCH_PRIORITY_OPEN,
    );
    if (openIndex >= 0) {
      return queues.essentials.splice(openIndex, 1)[0];
    }
    const lowPriorityIndex = queues.essentials.findIndex(
      (target) =>
        (target.priority ?? ITEM_DETAIL_PREFETCH_PRIORITY_OPEN) ===
        nextLowPriority,
    );
    const target =
      lowPriorityIndex >= 0
        ? queues.essentials.splice(lowPriorityIndex, 1)[0]
        : queues.essentials.shift();
    if (target !== undefined) {
      nextLowPriority =
        nextLowPriority === ITEM_DETAIL_PREFETCH_PRIORITY_ICEBOX
          ? ITEM_DETAIL_PREFETCH_PRIORITY_DONE
          : ITEM_DETAIL_PREFETCH_PRIORITY_ICEBOX;
    }
    return target;
  };

  const pump = (): void => {
    while (
      !paused &&
      inFlightWeight < concurrency &&
      queues.essentials.length + queues.remainder.length > 0
    ) {
      const stage: ItemDetailPrefetchStage =
        queues.essentials.length > 0 ? 'essentials' : 'remainder';
      const weight = weightOf(stage);
      if (inFlightWeight + weight > concurrency) return;
      const release =
        gate === undefined ? () => undefined : gate.tryStartBackground();
      if (release === null) return;
      const target =
        stage === 'essentials' ? takeEssentialTarget() : queues[stage].shift();
      if (target === undefined) {
        release();
        return;
      }
      inFlight += 1;
      inFlightWeight += weight;
      startedTargets.set(target.url, target);
      let unitReleased = false;
      const releaseUnit = (): void => {
        if (unitReleased) return;
        unitReleased = true;
        inFlight -= 1;
        inFlightWeight -= weight;
        release();
      };
      const controller = gate === undefined ? undefined : new AbortController();
      const activeEntry =
        controller === undefined
          ? undefined
          : {
              target,
              stage,
              controller,
              release: releaseUnit,
              storePending: false,
            };
      if (activeEntry !== undefined) {
        active.set(target.url, activeEntry);
      }
      void runTarget(
        target,
        stage,
        controller?.signal,
        stage === 'essentials'
          ? () => {
              if (activeEntry !== undefined) activeEntry.storePending = true;
              releaseUnit();
              pump();
            }
          : undefined,
      ).then(
        () => {
          if (activeEntry !== undefined) activeEntry.storePending = false;
          if (startedTargets.get(target.url) === target) {
            startedTargets.delete(target.url);
          }
          if (
            controller !== undefined &&
            active.get(target.url)?.controller !== controller
          ) {
            return;
          }
          active.delete(target.url);
          releaseUnit();
          pump();
          if (
            queues.essentials.length + queues.remainder.length + inFlight ===
              0 &&
            completedSinceSave > 0
          ) {
            saveSignatures();
          }
        },
        () => {
          if (activeEntry !== undefined) activeEntry.storePending = false;
          if (startedTargets.get(target.url) === target) {
            startedTargets.delete(target.url);
          }
          if (
            controller !== undefined &&
            active.get(target.url)?.controller !== controller
          ) {
            return;
          }
          active.delete(target.url);
          releaseUnit();
          pump();
        },
      );
    }
  };

  gate?.onForegroundStart(() => {
    const interrupted = [...active.values()].filter(
      (entry) => !entry.storePending,
    );
    for (const { controller } of interrupted) controller.abort();
    for (const { target, stage, release } of interrupted.reverse()) {
      queues[stage].unshift(target);
      headRequeues.add(target.url);
      release();
    }
    interrupted.forEach(({ target }) => {
      active.delete(target.url);
    });
    pump();
  });

  gate?.onBackgroundMayStart(pump);

  const requestRelatedPullRequests = (
    target: ItemDetailPrefetchTarget,
  ): void => {
    for (const waiting of Object.values(queues)) {
      const waitingIndex = waiting.findIndex(
        (waitingTarget) => waitingTarget.url === target.url,
      );
      if (waitingIndex >= 0) {
        waiting[waitingIndex] = {
          ...waiting[waitingIndex],
          loadsRelatedPullRequests: true,
        };
        return;
      }
    }
    if (active.get(target.url)?.target.loadsRelatedPullRequests === true) {
      return;
    }
    relatedPullRequestFollowUps.set(target.url, target);
  };

  const needsFetch = async (
    target: ItemDetailPrefetchTarget,
  ): Promise<boolean> => {
    if (signatures[target.url] !== target.signature) return true;
    return !(await hasLocalCopy(target));
  };

  const hasStoredEssentials = async (
    target: ItemDetailPrefetchTarget,
  ): Promise<boolean> =>
    signatures[ESSENTIALS_SIGNATURE_KEY_PREFIX + target.url] ===
      target.signature && (await hasLocalEssentialsCopy(target));

  const rememberLocalMarkdownSources = async (
    target: ItemDetailPrefetchTarget,
    prepareImageUrls = false,
  ): Promise<boolean> => {
    if (
      readLocalMarkdownSources === undefined ||
      onMarkdownFetched === undefined
    ) {
      return true;
    }
    try {
      const markdownSources = await readLocalMarkdownSources(target);
      if (markdownSources !== null) {
        if (prepareImageUrls) {
          for (const markdownSource of markdownSources) {
            imageUrlMemo.imageUrls(markdownSource);
            await yieldIfSliceExhausted();
          }
        }
        rememberStoredItemMarkdownSources(target.url, markdownSources);
        const body = markdownSources[0];
        if (body !== undefined) {
          seedConsoleItemDetailBodyMemory(target.url, body);
        }
        deliverMarkdown(target)(target.url, markdownSources);
      }
      const storedDetail = await readLocalItemDetailCopies(target.url);
      if (storedDetail !== null) {
        seedConsoleItemDetailMemory(
          target.url,
          storedDetail.body,
          storedDetail.comments,
        );
      }
      return true;
    } catch (cause: unknown) {
      console.warn(`Failed to prefetch images for ${target.url}:`, cause);
      return false;
    }
  };

  const deliverMarkdown =
    (target: ItemDetailPrefetchTarget) =>
    (itemUrl: string, markdownSources: string[]): void => {
      if (
        (target.priority ?? ITEM_DETAIL_PREFETCH_PRIORITY_OPEN) ===
        ITEM_DETAIL_PREFETCH_PRIORITY_OPEN
      ) {
        onOpenItemMarkdownFetched?.(itemUrl, markdownSources);
      }
      deliveredMarkdownCount += 1;
      onMarkdownFetched?.(itemUrl, markdownSources);
      queueStoredItemImageWarmup(itemUrl, markdownSources);
    };

  return {
    enqueue: async (targets: ItemDetailPrefetchTarget[]): Promise<void> => {
      let enqueueSliceStartedAt = performance.now();
      const yieldIfEnqueueSliceExhausted = async (): Promise<void> => {
        if (
          performance.now() - enqueueSliceStartedAt <
          ENQUEUE_SLICE_BUDGET_MS
        ) {
          return;
        }
        await yieldToMainThread();
        enqueueSliceStartedAt = performance.now();
      };
      let unchangedTargetCount = 0;
      retryFailedImages();
      for (const target of targets) {
        if (queuedUrls.has(target.url)) {
          if (target.loadsRelatedPullRequests) {
            requestRelatedPullRequests(target);
          }
          if (!replaceWaitingTarget(target)) {
            requestFetchAfterInFlight(target);
          }
        } else if (processedSignatures.get(target.url) !== target.signature) {
          queuedUrls.add(target.url);
          if (!(await needsFetch(target))) {
            queuedUrls.delete(target.url);
            unchangedTargetCount += 1;
            if (unchangedTargetCount % 50 === 0) {
              await new Promise<void>((resolve) => setTimeout(resolve, 0));
            }
            if (await rememberLocalMarkdownSources(target)) {
              processedSignatures.set(target.url, target.signature);
            }
          } else if (await hasStoredEssentials(target)) {
            queues.remainder.push(target);
            if (await rememberLocalMarkdownSources(target)) {
              processedSignatures.set(target.url, target.signature);
            }
          } else {
            enqueueEssentials(target);
          }
        }
        await yieldIfEnqueueSliceExhausted();
      }
      pump();
      if (queues.essentials.length + queues.remainder.length + inFlight === 0) {
        if (completedSinceSave > 0) saveSignatures();
      }
    },
    warmStored: async (targets: ItemDetailPrefetchTarget[]): Promise<void> => {
      await imageUrlMemo.hydrate();
      const orderedTargets = [...targets].sort(
        (left, right) =>
          (left.priority ?? ITEM_DETAIL_PREFETCH_PRIORITY_OPEN) -
          (right.priority ?? ITEM_DETAIL_PREFETCH_PRIORITY_OPEN),
      );
      const scanStartDeliveredCount = deliveredMarkdownCount;
      let nextPersistenceCount = scanStartDeliveredCount + 100;
      for (const [targetIndex, target] of orderedTargets.entries()) {
        if (targetIndex > 0) await yieldIfSliceExhausted();
        await rememberLocalMarkdownSources(target, true);
        if (deliveredMarkdownCount >= nextPersistenceCount) {
          await imageUrlMemo.persist();
          nextPersistenceCount += 100;
        }
      }
      await imageUrlMemo.persist();
    },
    pause: (): void => {
      paused = true;
      const interrupted = [...active.values()].filter(
        (entry) => !entry.storePending,
      );
      for (const { controller } of interrupted) controller.abort();
      for (const { target, stage } of interrupted.reverse()) {
        queues[stage].unshift(target);
        headRequeues.add(target.url);
      }
      interrupted.forEach(({ target, release }) => {
        active.delete(target.url);
        release();
      });
      if (completedSinceSave > 0) saveSignatures();
    },
    flush: (): void => {
      if (completedSinceSave > 0) saveSignatures();
    },
    resume: (): void => {
      paused = false;
      pump();
    },
    resumeAfterNetworkFailure,
    pendingCount: (): number =>
      queues.essentials.length + queues.remainder.length + inFlight,
  };
};

const localStorageSignatureStore: ItemDetailSignatureStore = {
  load: () => {
    try {
      const raw = localStorage.getItem(SIGNATURE_STORAGE_KEY);
      const parsed: unknown = raw === null ? {} : JSON.parse(raw);
      return isRecord(parsed) ? (parsed as Record<string, string>) : {};
    } catch (cause: unknown) {
      console.warn('Failed to read the item detail signatures:', cause);
      return {};
    }
  },
  save: (signatures) => {
    localStorage.setItem(SIGNATURE_STORAGE_KEY, JSON.stringify(signatures));
  },
};

let networkFailureHandler: (() => void) | null = null;

export const setItemDetailPrefetchNetworkFailureHandler = (
  handler: (() => void) | null,
): void => {
  networkFailureHandler = handler;
};

const storedItemMarkdownSources = new Map<string, string[]>();
const STORED_ITEM_MARKDOWN_SOURCE_LIMIT = 200;
const rememberStoredItemMarkdownSources = (
  itemUrl: string,
  markdownSources: string[],
): void => {
  storedItemMarkdownSources.delete(itemUrl);
  storedItemMarkdownSources.set(itemUrl, markdownSources);
  while (storedItemMarkdownSources.size > STORED_ITEM_MARKDOWN_SOURCE_LIMIT) {
    const oldestItemUrl = storedItemMarkdownSources.keys().next().value;
    if (oldestItemUrl === undefined) return;
    storedItemMarkdownSources.delete(oldestItemUrl);
  }
};

const pendingVideoPrefetchSources = new Map<string, Set<string>>();
const videoPrefetchRuns = new Map<string, Promise<void>>();

const runVideoPrefetch = (
  itemUrl: string,
  attachmentUrls: readonly string[],
): Promise<void> => {
  const pending = pendingVideoPrefetchSources.get(itemUrl) ?? new Set<string>();
  for (const source of attachmentUrls) {
    pending.add(source);
  }
  pendingVideoPrefetchSources.set(itemUrl, pending);
  const existingRun = videoPrefetchRuns.get(itemUrl);
  if (existingRun !== undefined) return existingRun;
  const run = (async (): Promise<void> => {
    do {
      const sources = Array.from(pending);
      pending.clear();
      await prefetchAttachmentVideos(
        itemUrl,
        sources,
        undefined,
        sharedConsoleRequestPriorityGate,
        {
          whenImagesIdle: () =>
            sharedConsoleImagePrefetcher.whenVideoPrefetchMayStart(itemUrl),
          isImagesIdle: () =>
            sharedConsoleImagePrefetcher.mayStartVideoPrefetch(itemUrl),
        },
      );
    } while (pending.size > 0);
  })();
  videoPrefetchRuns.set(itemUrl, run);
  const finish = (): void => {
    videoPrefetchRuns.delete(itemUrl);
    pendingVideoPrefetchSources.delete(itemUrl);
  };
  void run.then(finish, finish);
  return run;
};

const sharedPrefetcher = createItemDetailPrefetcher({
  client: createConsoleApiClient({ localCopyFallback: false }),
  signatureStore: localStorageSignatureStore,
  hasLocalCopy: hasLocalItemDetailCopy,
  hasLocalEssentialsCopy: hasLocalItemEssentialsCopy,
  takeSyncDeliveredDetail: takeConsoleDetailDelivered,
  retryFailedImages: () => sharedConsoleImagePrefetcher.retryNetworkFailed(),
  concurrency: CONSOLE_ITEM_DETAIL_PREFETCH_CONCURRENCY,
  gate: sharedConsoleRequestPriorityGate,
  onNetworkFailure: () => {
    networkFailureHandler?.();
  },
  onMarkdownFetched: (itemUrl, markdownSources) => {
    rememberStoredItemMarkdownSources(itemUrl, markdownSources);
    sharedConsoleImagePrefetcher.enqueue(itemUrl, markdownSources);
    const attachmentUrls = markdownSources.flatMap(collectBareAttachmentUrls);
    void prefetchAttachmentKinds(itemUrl, attachmentUrls);
    void runVideoPrefetch(itemUrl, attachmentUrls);
  },
  readLocalMarkdownSources: (target) =>
    readLocalItemMarkdownSources(target.url),
});

const RETAINED_IMAGE_LIMIT = 50;
const retainedImages: HTMLImageElement[] = [];
const retainedImageUrls = new Set<string>();
let imageWarmupTail = Promise.resolve();

const retainStoredItemImagesForImmediateDisplay = async (
  itemUrl: string,
  markdownSources: string[],
): Promise<void> => {
  for (const markdown of markdownSources) {
    if (retainedImages.length >= RETAINED_IMAGE_LIMIT) return;
    for (const source of sharedConsoleImageUrlMemo?.imageUrls(markdown) ?? []) {
      const proxyUrl = buildImageProxyUrl(source, itemUrl);
      if (retainedImageUrls.has(proxyUrl)) continue;
      if (retainedImages.length >= RETAINED_IMAGE_LIMIT) return;
      const image = new Image();
      image.src = proxyUrl;
      retainedImages.push(image);
      retainedImageUrls.add(proxyUrl);
    }
  }
};

const queueStoredItemImageWarmup = (
  itemUrl: string,
  markdownSources: string[],
): void => {
  imageWarmupTail = imageWarmupTail.then(() =>
    retainStoredItemImagesForImmediateDisplay(itemUrl, markdownSources),
  );
};

if (typeof window !== 'undefined') {
  const resumeAfterNetworkFailure = (): void => {
    sharedPrefetcher.resumeAfterNetworkFailure();
  };
  window.addEventListener('online', resumeAfterNetworkFailure);
  window.addEventListener(
    CONSOLE_SERVER_REACHABLE_EVENT,
    resumeAfterNetworkFailure,
  );
}

export const enqueueConsoleItemDetailPrefetch = (
  listPayload: unknown,
  tab: ConsoleTabName,
): void => {
  sharedPrefetcher
    .enqueue(itemDetailTargetsFromListPayload(listPayload, tab))
    .catch((cause: unknown) => {
      console.warn('Failed to queue the item detail prefetch:', cause);
    });
};

export const warmStoredConsoleItemDetails = async (
  listPayload: unknown,
  tab: ConsoleTabName,
): Promise<void> => {
  await sharedPrefetcher.warmStored(
    itemDetailTargetsFromListPayload(listPayload, tab),
  );
};

const readStoredItemMarkdownSources = async (
  itemUrl: string,
): Promise<string[] | null> => {
  let markdownSources = storedItemMarkdownSources.get(itemUrl) ?? null;
  if (markdownSources === null) {
    const memory = readConsoleItemDetailMemory(itemUrl);
    if (memory?.body !== undefined) {
      markdownSources = [
        memory.body,
        ...(memory.comments?.map((comment) => comment.body) ?? []),
      ];
      if (memory.comments !== undefined) {
        rememberStoredItemMarkdownSources(itemUrl, markdownSources);
      }
    }
  }
  if (markdownSources === null) {
    const storedCopies = await readLocalItemDetailCopies(itemUrl);
    if (storedCopies !== null) {
      seedConsoleItemDetailMemory(
        itemUrl,
        storedCopies.body,
        storedCopies.comments,
      );
      markdownSources = [
        storedCopies.body,
        ...storedCopies.comments.map((comment) => comment.body),
      ];
      rememberStoredItemMarkdownSources(itemUrl, markdownSources);
    }
  }
  return markdownSources;
};

const readStoredVideoProxyUrls = async (
  itemUrl: string,
  markdownSources: string[],
): Promise<string[]> => {
  const sources = markdownSources.flatMap(collectBareAttachmentUrls);
  const kinds = await Promise.all(
    sources.map((source) => readStoredVideoAttachmentKind(source, itemUrl)),
  );
  return sources
    .filter((_, index) => kinds[index] === 'video')
    .map((source) => buildAttachmentMediaUrl(source, itemUrl));
};

export const resumeConsoleItemVideoPrefetch = async (
  itemUrl: string,
): Promise<void> => {
  const markdownSources = await readStoredItemMarkdownSources(itemUrl);
  if (markdownSources !== null) {
    sharedConsoleImagePrefetcher.enqueue(itemUrl, markdownSources);
    await runVideoPrefetch(
      itemUrl,
      markdownSources.flatMap(collectBareAttachmentUrls),
    );
  }
};

let pendingVideoWarmupGeneration = 0;

export const warmStoredPendingConsoleItemVideos = async (
  itemUrls: readonly string[],
): Promise<void> => {
  pendingVideoWarmupGeneration += 1;
  const generation = pendingVideoWarmupGeneration;
  let retainedCount = 0;
  for (const itemUrl of itemUrls) {
    if (
      retainedCount >= RETAINED_STORED_VIDEO_LIMIT ||
      generation !== pendingVideoWarmupGeneration
    )
      return;
    const markdownSources = await readStoredItemMarkdownSources(itemUrl);
    if (markdownSources === null) continue;
    const proxyUrls = await readStoredVideoProxyUrls(itemUrl, markdownSources);
    await waitForConsoleForegroundIdle();
    if (generation !== pendingVideoWarmupGeneration) return;
    for (const proxyUrl of proxyUrls.slice(
      0,
      RETAINED_STORED_VIDEO_LIMIT - retainedCount,
    )) {
      retainStoredVideo(proxyUrl);
      retainedCount += 1;
    }
  }
};

export const warmStoredConsoleItemVideos = async (
  itemUrl: string,
): Promise<void> => {
  const markdownSources = await readStoredItemMarkdownSources(itemUrl);
  if (markdownSources !== null) {
    void retainStoredItemImagesForImmediateDisplay(itemUrl, markdownSources);
    for (const proxyUrl of await readStoredVideoProxyUrls(
      itemUrl,
      markdownSources,
    )) {
      retainStoredVideo(proxyUrl);
    }
  }
};

export const resumeConsoleItemDetailPrefetch = (): void => {
  sharedPrefetcher.resume();
};

export const pauseConsoleItemDetailPrefetch = (): void => {
  sharedPrefetcher.pause();
};

if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  const flushWhenHidden = (): void => {
    if (document.visibilityState === 'hidden') sharedPrefetcher.flush();
  };
  document.addEventListener('visibilitychange', flushWhenHidden);
  window.addEventListener('pagehide', () => sharedPrefetcher.flush());
}
