import { prefetchAttachmentKinds } from '../hooks/useAttachmentKinds';
import type { ConsoleTabName } from '../logic/types';
import {
  buildAttachmentMediaUrl,
  collectBareAttachmentUrls,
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
import {
  extractProxyableImageUrlsFromMarkdown,
  hasStoredImageCopy,
  sharedConsoleImagePrefetcher,
} from './consoleImagePrefetch';
import {
  seedConsoleItemDetailBodyMemory,
  seedConsoleItemDetailMemory,
} from './consoleItemDetailMemory';
import { itemDetailLoadsRelatedPullRequests } from './consoleItemDetailResources';
import {
  type ConsoleRequestPriorityGate,
  sharedConsoleRequestPriorityGate,
} from './consoleRequestPriorityGate';
import {
  hasStoredVideoCopy,
  prefetchAttachmentVideos,
  retainStoredVideo,
} from './consoleVideoPrefetch';
import { buildImageProxyUrl } from './imageProxy';
import { yieldToMainThread } from './yieldToMainThread';

export const CONSOLE_ITEM_DETAIL_PREFETCH_CONCURRENCY = 4;
const SIGNATURE_STORAGE_KEY = 'console-item-detail-signatures';
const ESSENTIALS_SIGNATURE_KEY_PREFIX = 'essentials:';
const FAST_DETAIL_BODY_KEY_PREFIX = 'console-fast-detail-body:';
const FAST_DETAIL_BODY_LIMIT = 100;

const readFastStoredDetailBodies = (): void => {
  if (typeof window === 'undefined') return;
  try {
    for (let index = 0; index < window.localStorage.length; index += 1) {
      const key = window.localStorage.key(index);
      if (key === null || !key.startsWith(FAST_DETAIL_BODY_KEY_PREFIX)) {
        continue;
      }
      const raw = window.localStorage.getItem(key);
      if (raw === null) continue;
      const parsed: unknown = JSON.parse(raw);
      if (!isRecord(parsed)) continue;
      const itemUrl = parsed.itemUrl;
      const body = parsed.body;
      if (typeof itemUrl === 'string' && typeof body === 'string') {
        seedConsoleItemDetailBodyMemory(itemUrl, body);
      }
    }
  } catch (cause: unknown) {
    console.warn('Failed to read the fast console detail copy:', cause);
  }
};

const writeFastStoredDetailBody = (itemUrl: string, body: string): void => {
  if (typeof window === 'undefined') return;
  try {
    const key = `${FAST_DETAIL_BODY_KEY_PREFIX}${encodeURIComponent(itemUrl)}`;
    window.localStorage.setItem(
      key,
      JSON.stringify({ itemUrl, body, storedAt: Date.now() }),
    );
    const keys = Array.from(
      { length: window.localStorage.length },
      (_, index) => window.localStorage.key(index),
    ).filter(
      (storedKey): storedKey is string =>
        storedKey !== null && storedKey.startsWith(FAST_DETAIL_BODY_KEY_PREFIX),
    );
    if (keys.length <= FAST_DETAIL_BODY_LIMIT) return;
    keys
      .sort((left, right) => {
        const leftValue = window.localStorage.getItem(left) ?? '';
        const rightValue = window.localStorage.getItem(right) ?? '';
        return leftValue.localeCompare(rightValue);
      })
      .slice(0, keys.length - FAST_DETAIL_BODY_LIMIT)
      .forEach((oldKey) => window.localStorage.removeItem(oldKey));
  } catch (cause: unknown) {
    console.warn('Failed to write the fast console detail copy:', cause);
  }
};

export const persistFastStoredDetailBody = (
  itemUrl: string,
  body: string,
): void => {
  seedConsoleItemDetailBodyMemory(itemUrl, body);
  writeFastStoredDetailBody(itemUrl, body);
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

readFastStoredDetailBodies();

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

const ESSENTIALS_REQUEST_COUNT = 2;
const SYNCHRONOUS_SLICE_BUDGET_MS = 40;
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
): Promise<void> => {
  const [body, comments] = await Promise.all([
    signal === undefined
      ? client.fetchItemBody(target.url)
      : client.fetchItemBody(target.url, signal),
    signal === undefined
      ? client.fetchComments(target.url)
      : client.fetchComments(target.url, signal),
  ]);
  await storeLocalItemDetailCopies(target.url, body, comments);
  seedConsoleItemDetailMemory(target.url, body, comments);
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
  } = options;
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
  const failedAttempts = new Map<string, number>();
  const headRequeues = new Set<string>();
  const active = new Map<
    string,
    {
      target: ItemDetailPrefetchTarget;
      stage: ItemDetailPrefetchStage;
      controller: AbortController;
      release: () => void;
    }
  >();
  let inFlight = 0;
  let inFlightWeight = 0;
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

  const runTarget = async (
    target: ItemDetailPrefetchTarget,
    stage: ItemDetailPrefetchStage,
    signal?: AbortSignal,
  ): Promise<void> => {
    try {
      if (stage === 'essentials') {
        await fetchItemEssentials(
          client,
          target,
          deliverMarkdown(target),
          signal,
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
        await yieldToMainThread();
        return;
      }
      await fetchItemRemainder(client, target, deliverMarkdown(target), signal);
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
      const controller = gate === undefined ? undefined : new AbortController();
      if (controller !== undefined) {
        active.set(target.url, { target, stage, controller, release });
      }
      void runTarget(target, stage, controller?.signal).then(
        () => {
          if (
            controller !== undefined &&
            active.get(target.url)?.controller !== controller
          ) {
            return;
          }
          active.delete(target.url);
          inFlight -= 1;
          inFlightWeight -= weight;
          release();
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
          if (
            controller !== undefined &&
            active.get(target.url)?.controller !== controller
          ) {
            return;
          }
          active.delete(target.url);
          inFlight -= 1;
          inFlightWeight -= weight;
          release();
          pump();
        },
      );
    }
  };

  gate?.onForegroundStart(() => {
    const interrupted = [...active.values()];
    for (const { controller } of interrupted) controller.abort();
    for (const { target, stage } of interrupted.reverse()) {
      queues[stage].unshift(target);
      headRequeues.add(target.url);
      inFlight -= 1;
      inFlightWeight -= weightOf(stage);
    }
    interrupted.forEach(({ target, release }) => {
      active.delete(target.url);
      release();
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
        const body = markdownSources[0];
        if (body !== undefined) {
          seedConsoleItemDetailBodyMemory(target.url, body);
          writeFastStoredDetailBody(target.url, body);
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
      onMarkdownFetched?.(itemUrl, markdownSources);
      queueStoredItemImageWarmup(itemUrl, markdownSources);
      queueStoredItemVideoWarmup(itemUrl, markdownSources);
      if (
        (target.priority ?? ITEM_DETAIL_PREFETCH_PRIORITY_OPEN) ===
        ITEM_DETAIL_PREFETCH_PRIORITY_OPEN
      ) {
        onOpenItemMarkdownFetched?.(itemUrl, markdownSources);
      }
    };

  return {
    enqueue: async (targets: ItemDetailPrefetchTarget[]): Promise<void> => {
      let sliceStartedAt = performance.now();
      const yieldIfSliceExhausted = async (): Promise<void> => {
        if (performance.now() - sliceStartedAt < SYNCHRONOUS_SLICE_BUDGET_MS) {
          return;
        }
        await yieldToMainThread();
        sliceStartedAt = performance.now();
      };
      let unchangedTargetCount = 0;
      retryFailedImages();
      for (const target of targets) {
        if (queuedUrls.has(target.url)) {
          if (target.loadsRelatedPullRequests) {
            requestRelatedPullRequests(target);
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
        await yieldIfSliceExhausted();
      }
      pump();
      if (queues.essentials.length + queues.remainder.length + inFlight === 0) {
        if (completedSinceSave > 0) saveSignatures();
      }
    },
    warmStored: async (targets: ItemDetailPrefetchTarget[]): Promise<void> => {
      const orderedTargets = [...targets].sort(
        (left, right) =>
          (left.priority ?? ITEM_DETAIL_PREFETCH_PRIORITY_OPEN) -
          (right.priority ?? ITEM_DETAIL_PREFETCH_PRIORITY_OPEN),
      );
      for (const target of orderedTargets) {
        await rememberLocalMarkdownSources(target);
      }
      await videoWarmupTail;
    },
    pause: (): void => {
      paused = true;
      const interrupted = [...active.values()];
      for (const { controller } of interrupted) controller.abort();
      for (const { target, stage } of interrupted.reverse()) {
        queues[stage].unshift(target);
        headRequeues.add(target.url);
        inFlight -= 1;
        inFlightWeight -= weightOf(stage);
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

const sharedPrefetcher = createItemDetailPrefetcher({
  client: createConsoleApiClient({ localCopyFallback: false }),
  signatureStore: localStorageSignatureStore,
  hasLocalCopy: hasLocalItemDetailCopy,
  hasLocalEssentialsCopy: hasLocalItemEssentialsCopy,
  retryFailedImages: () => sharedConsoleImagePrefetcher.retryNetworkFailed(),
  concurrency: CONSOLE_ITEM_DETAIL_PREFETCH_CONCURRENCY,
  gate: sharedConsoleRequestPriorityGate,
  onNetworkFailure: () => {
    networkFailureHandler?.();
  },
  onMarkdownFetched: (itemUrl, markdownSources) => {
    sharedConsoleImagePrefetcher.enqueue(itemUrl, markdownSources);
    const attachmentUrls = markdownSources.flatMap((source) =>
      collectBareAttachmentUrls(source),
    );
    void prefetchAttachmentKinds(itemUrl, attachmentUrls);
    void prefetchAttachmentVideos(
      itemUrl,
      attachmentUrls,
      undefined,
      sharedConsoleRequestPriorityGate,
    );
  },
  readLocalMarkdownSources: (target) =>
    readLocalItemMarkdownSources(target.url),
});

const RETAINED_IMAGE_LIMIT = 50;
const retainedImages: HTMLImageElement[] = [];
const retainedImageUrls = new Set<string>();
let imageWarmupTail = Promise.resolve();
let videoWarmupTail = Promise.resolve();

const retainStoredItemImagesForImmediateDisplay = async (
  itemUrl: string,
  markdownSources: string[],
): Promise<void> => {
  for (const source of markdownSources.flatMap(
    extractProxyableImageUrlsFromMarkdown,
  )) {
    const proxyUrl = buildImageProxyUrl(source, itemUrl);
    if (retainedImageUrls.has(proxyUrl)) continue;
    if (!(await hasStoredImageCopy(proxyUrl))) continue;
    if (retainedImages.length >= RETAINED_IMAGE_LIMIT) return;
    const image = new Image();
    image.src = proxyUrl;
    retainedImages.push(image);
    retainedImageUrls.add(proxyUrl);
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

const retainStoredItemVideosForImmediateDisplay = async (
  itemUrl: string,
  markdownSources: string[],
): Promise<void> => {
  const proxyUrls = await Promise.all(
    markdownSources.flatMap(collectBareAttachmentUrls).map(async (source) => {
      const proxyUrl = buildAttachmentMediaUrl(source, itemUrl);
      return (await hasStoredVideoCopy(proxyUrl)) ? proxyUrl : null;
    }),
  );
  for (const proxyUrl of proxyUrls) {
    if (proxyUrl === null) continue;
    retainStoredVideo(proxyUrl);
  }
};

const queueStoredItemVideoWarmup = (
  itemUrl: string,
  markdownSources: string[],
): void => {
  videoWarmupTail = videoWarmupTail.then(() =>
    retainStoredItemVideosForImmediateDisplay(itemUrl, markdownSources),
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
