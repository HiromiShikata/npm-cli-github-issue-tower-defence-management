import { useCallback, useEffect, useRef, useState } from 'react';
import type { ConsoleRelatedPullRequestView } from '../components/detail/ConsoleItemDetail';
import {
  isConsoleServerSideFailure,
  readLocalItemBodyCopy,
} from '../lib/consoleApi';
import { readStoredConsoleDetail } from '../lib/consoleDeviceStore';
import {
  readConsoleItemDetailMemory,
  subscribeToConsoleDetailWrites,
} from '../lib/consoleItemDetailMemory';
import { itemDetailLoadsRelatedPullRequests } from '../lib/consoleItemDetailResources';
import { sharedConsoleRequestPriorityGate } from '../lib/consoleRequestPriorityGate';
import { readStoredItemDetailValues } from '../lib/consoleStoredItemDetail';
import type { ResourceCache } from '../lib/resourceCache';
import type {
  ConsoleChangedFile,
  ConsoleComment,
  ConsoleCommit,
  ConsoleCrossReference,
  ConsoleIssueState,
  ConsoleListItem,
  ConsolePullRequestStatus,
  ConsoleRelatedPullRequest,
  ConsoleTabName,
} from '../logic/types';
import { startLoadWithNetworkRetry } from './networkRetryingLoad';
import type { ConsoleCaches } from './useConsoleCaches';
import { useConsoleResource } from './useConsoleResource';

const EMPTY_COMMENTS: ConsoleComment[] = [];
const EMPTY_CROSS_REFERENCES: ConsoleCrossReference[] = [];
const EMPTY_FILES: ConsoleChangedFile[] = [];
const EMPTY_COMMITS: ConsoleCommit[] = [];
const EMPTY_RELATED: ConsoleRelatedPullRequest[] = [];
const DEFAULT_STATE: ConsoleIssueState = {
  state: 'open',
  merged: false,
  isPullRequest: false,
  title: '',
  stateReason: '',
};
const DEFAULT_PR_STATUS: ConsolePullRequestStatus = {
  found: false,
  isConflicted: false,
  mergeableStatus: 'UNKNOWN',
  isPassedAllCiJob: false,
  isCiStateSuccess: false,
  isBranchOutOfDate: false,
  missingRequiredCheckNames: [],
};

export type ConsoleItemDetailData = {
  state: ConsoleIssueState | null;
  body: string;
  bodyIsLoading: boolean;
  bodyIsReadingStoredCopy: boolean;
  bodyError: string | null;
  comments: ConsoleComment[];
  commentsAreLoading: boolean;
  commentsAreReadingStoredCopy: boolean;
  commentsError: string | null;
  crossReferences: ConsoleCrossReference[];
  crossReferencesAreLoading: boolean;
  crossReferencesAreReadingStoredCopy: boolean;
  crossReferencesError: string | null;
  files: ConsoleChangedFile[];
  filesAreLoading: boolean;
  filesError: string | null;
  commits: ConsoleCommit[];
  commitsAreLoading: boolean;
  commitsError: string | null;
  stateError: string | null;
  pullRequestStatus: ConsolePullRequestStatus | null;
  pullRequestStatusError: string | null;
  relatedPullRequests: ConsoleRelatedPullRequestView[];
  relatedPullRequestsError: string | null;
  unconfirmedSections: string[];
};

/** The revision of the last device copy this module applied per item, so an older copy arriving late cannot replace a newer one. */
const appliedStoredRevisions = new Map<string, number>();
const APPLIED_STORED_REVISIONS_MAX_ENTRIES = 500;

const storedRevisionKey = (pjcode: string, projectItemId: string): string =>
  `${pjcode}\u0000${projectItemId}`;

const rememberAppliedStoredRevision = (
  pjcode: string,
  projectItemId: string,
  revision: number,
): void => {
  const mapKey = storedRevisionKey(pjcode, projectItemId);
  appliedStoredRevisions.delete(mapKey);
  appliedStoredRevisions.set(mapKey, revision);
  while (appliedStoredRevisions.size > APPLIED_STORED_REVISIONS_MAX_ENTRIES) {
    const oldest = appliedStoredRevisions.keys().next().value;
    if (oldest === undefined) return;
    appliedStoredRevisions.delete(oldest);
  }
};

/** The `sourceUpdatedAt` a stored detail file was built from, as epoch ms; null when the file has none. */
const storedSourceTime = (detail: object): number | null => {
  const value = (detail as { sourceUpdatedAt?: unknown }).sourceUpdatedAt;
  if (typeof value !== 'string') return null;
  const time = Date.parse(value);
  return Number.isNaN(time) ? null : time;
};

/** Items whose detail was fetched live over the network in this page session, with the board updatedAt (epoch ms, null when unknown) at that time. */
const liveFetchedDetails = new Map<string, { updatedAt: number | null }>();
const LIVE_FETCHED_DETAILS_MAX_ENTRIES = 500;

const rememberLiveFetchedDetail = (
  pjcode: string,
  projectItemId: string,
  updatedAt: number | null,
): void => {
  const mapKey = storedRevisionKey(pjcode, projectItemId);
  liveFetchedDetails.delete(mapKey);
  liveFetchedDetails.set(mapKey, { updatedAt });
  while (liveFetchedDetails.size > LIVE_FETCHED_DETAILS_MAX_ENTRIES) {
    const oldest = liveFetchedDetails.keys().next().value;
    if (oldest === undefined) return;
    liveFetchedDetails.delete(oldest);
  }
};

/** Replaces the cached value even when an older copy is already there; ResourceCache.seed alone would keep the older one. */
const replaceCachedValue = <T>(
  cache: ResourceCache<T>,
  key: string,
  value: T,
): void => {
  cache.invalidate(key);
  cache.seed(key, value, true);
};

export const useConsoleItemDetailData = (
  caches: ConsoleCaches,
  item: ConsoleListItem | null,
  tab?: ConsoleTabName | null,
  pjcode?: string | null,
): ConsoleItemDetailData => {
  const key = item !== null ? `${item.repo}#${item.number}` : null;
  const url = item !== null ? item.url : null;
  const isPr = item?.isPr ?? false;
  const memoryDetail =
    url === null ? undefined : readConsoleItemDetailMemory(url);
  if (key !== null && memoryDetail !== undefined) {
    if (
      memoryDetail.body !== undefined &&
      caches.body.peek(key) === undefined
    ) {
      caches.body.seed(key, memoryDetail.body);
    }
    if (
      memoryDetail.comments !== undefined &&
      caches.comments.peek(key) === undefined
    ) {
      caches.comments.seed(key, memoryDetail.comments);
    }
  }
  const [storedDetailReady, setStoredDetailReady] = useState(
    item === null || typeof item.projectItemId !== 'string',
  );
  /** Set once the device store read of this item has finished, whether or not it held a copy. */
  const [storedDetailSettled, setStoredDetailSettled] = useState(
    item === null ||
      typeof item.projectItemId !== 'string' ||
      pjcode === null ||
      pjcode === undefined,
  );
  const hasInMemoryDetail =
    key !== null &&
    (caches.body.peek(key) !== undefined ||
      caches.comments.peek(key) !== undefined);
  const isStoredDetailLoading =
    pjcode !== null && pjcode !== undefined && !storedDetailReady;
  const resourceKey = hasInMemoryDetail || !isStoredDetailLoading ? key : null;
  const commentsResourceKey = key;
  useEffect(() => {
    if (
      item === null ||
      typeof item.projectItemId !== 'string' ||
      pjcode === null ||
      pjcode === undefined
    )
      return;
    let active = true;
    const projectItemId = item.projectItemId;
    const storedKey = key ?? '';
    const applyStoredRecord = (record: unknown): void => {
      if (!active || record === null || typeof record !== 'object') return;
      const detail = (record as { detail?: unknown }).detail;
      if (typeof detail !== 'object' || detail === null) return;
      const revision = (record as { revision?: unknown }).revision;
      const applied = appliedStoredRevisions.get(
        storedRevisionKey(pjcode, projectItemId),
      );
      if (typeof revision === 'number') {
        if (applied !== undefined && revision <= applied) return;
      }
      const liveFetch = liveFetchedDetails.get(
        storedRevisionKey(pjcode, projectItemId),
      );
      if (liveFetch !== undefined) {
        const storedAt = storedSourceTime(detail);
        if (
          storedAt === null ||
          liveFetch.updatedAt === null ||
          storedAt <= liveFetch.updatedAt
        )
          return;
      }
      if (typeof revision === 'number') {
        rememberAppliedStoredRevision(pjcode, projectItemId, revision);
      }
      const values = readStoredItemDetailValues(detail, item.url);
      if (values.body !== undefined)
        replaceCachedValue(caches.body, storedKey, values.body);
      if (values.comments !== undefined)
        replaceCachedValue(caches.comments, storedKey, values.comments);
      if (values.state !== undefined)
        replaceCachedValue(caches.state, storedKey, values.state);
      if (values.crossReferences !== undefined)
        replaceCachedValue(
          caches.crossReferences,
          storedKey,
          values.crossReferences,
        );
      if (values.files !== undefined)
        replaceCachedValue(caches.files, storedKey, values.files);
      if (values.commits !== undefined)
        replaceCachedValue(caches.commits, storedKey, values.commits);
      if (values.pullRequestStatus !== undefined)
        replaceCachedValue(
          caches.prStatus,
          storedKey,
          values.pullRequestStatus,
        );
      if (values.relatedPullRequests !== undefined)
        replaceCachedValue(
          caches.relatedPrs,
          storedKey,
          values.relatedPullRequests,
        );
      for (const [relatedUrl, files] of values.relatedFilesByUrl)
        replaceCachedValue(caches.files, relatedUrl, files);
      for (const [relatedUrl, commits] of values.relatedCommitsByUrl)
        replaceCachedValue(caches.commits, relatedUrl, commits);
    };
    const readStoredDetail = (): Promise<void> =>
      readStoredConsoleDetail(pjcode, projectItemId)
        .then(applyStoredRecord)
        .catch((error: unknown) =>
          console.error('Failed to read stored detail', error),
        );
    const unsubscribeFromDetailWrites = subscribeToConsoleDetailWrites(
      (changedPjcode, projectItemIds) => {
        if (changedPjcode !== pjcode || !projectItemIds.includes(projectItemId))
          return;
        void readStoredDetail();
      },
    );
    if (
      key !== null &&
      caches.body.peek(key) !== undefined &&
      caches.comments.peek(key) !== undefined &&
      caches.state.peek(key) !== undefined &&
      caches.crossReferences.peek(key) !== undefined &&
      (!isPr ||
        (caches.files.peek(key) !== undefined &&
          caches.commits.peek(key) !== undefined &&
          caches.prStatus.peek(key) !== undefined))
    ) {
      setStoredDetailSettled(true);
      return () => {
        active = false;
        unsubscribeFromDetailWrites();
      };
    }
    setStoredDetailReady(false);
    setStoredDetailSettled(false);
    void readLocalItemBodyCopy(item.url)
      .then((body) => {
        if (!active || body === null) return;
        if (caches.body.peek(storedKey) === undefined)
          caches.body.seed(storedKey, body, true);
        setStoredDetailReady(true);
      })
      .catch(() => undefined);
    void readStoredDetail().finally(() => {
      if (!active) return;
      setStoredDetailReady(true);
      setStoredDetailSettled(true);
    });
    return () => {
      active = false;
      unsubscribeFromDetailWrites();
    };
  }, [caches, isPr, item, key, pjcode]);

  const itemUpdatedAtRef = useRef<string | null | undefined>(item?.updatedAt);
  itemUpdatedAtRef.current = item?.updatedAt;
  const liveItemProjectItemId = item?.projectItemId;
  const markLiveDetailFetch = useCallback(
    (servedFromLocalCopy: boolean): void => {
      if (
        pjcode === null ||
        pjcode === undefined ||
        typeof liveItemProjectItemId !== 'string' ||
        servedFromLocalCopy
      )
        return;
      const updatedAt = itemUpdatedAtRef.current
        ? Date.parse(itemUpdatedAtRef.current)
        : Number.NaN;
      rememberLiveFetchedDetail(
        pjcode,
        liveItemProjectItemId,
        Number.isNaN(updatedAt) ? null : updatedAt,
      );
    },
    [pjcode, liveItemProjectItemId],
  );
  const onBodyLiveFetch = useCallback(
    () => markLiveDetailFetch(caches.body.wasServedFromLocalCopy(url ?? '')),
    [caches, url, markLiveDetailFetch],
  );
  const onCommentsLiveFetch = useCallback(
    () =>
      markLiveDetailFetch(caches.comments.wasServedFromLocalCopy(url ?? '')),
    [caches, url, markLiveDetailFetch],
  );

  const body = useConsoleResource(
    caches.body,
    resourceKey,
    url,
    '',
    undefined,
    false,
    onBodyLiveFetch,
  );
  const state = useConsoleResource(
    caches.state,
    resourceKey,
    url,
    DEFAULT_STATE,
    undefined,
    false,
  );
  const comments = useConsoleResource(
    caches.comments,
    commentsResourceKey,
    url,
    EMPTY_COMMENTS,
    undefined,
    false,
    onCommentsLiveFetch,
  );

  const previousItemVersion = useRef<{
    key: string | null;
    updatedAt: string | null | undefined;
  }>({ key, updatedAt: item?.updatedAt });
  useEffect(() => {
    const previous = previousItemVersion.current;
    previousItemVersion.current = { key, updatedAt: item?.updatedAt };
    if (
      key === null ||
      url === null ||
      previous.key !== key ||
      previous.updatedAt === item?.updatedAt
    ) {
      return;
    }
    void Promise.allSettled([
      caches.body.refresh(key, url),
      caches.comments.refresh(key, url),
    ]);
  }, [caches, item?.updatedAt, key, url]);

  const crossReferences = useConsoleResource(
    caches.crossReferences,
    resourceKey,
    url,
    EMPTY_CROSS_REFERENCES,
    undefined,
    true,
  );
  const files = useConsoleResource(
    caches.files,
    isPr ? resourceKey : null,
    isPr ? url : null,
    EMPTY_FILES,
    undefined,
    false,
  );
  const commits = useConsoleResource(
    caches.commits,
    isPr ? resourceKey : null,
    isPr ? url : null,
    EMPTY_COMMITS,
    undefined,
    false,
  );
  const prStatus = useConsoleResource(
    caches.prStatus,
    isPr ? resourceKey : null,
    isPr ? url : null,
    DEFAULT_PR_STATUS,
    undefined,
    false,
  );
  const boardListsRelatedPullRequests = itemDetailLoadsRelatedPullRequests({
    isPr,
    relatedOpenPullRequestCount: item?.relatedOpenPullRequestUrls.length ?? 0,
    tab: tab ?? null,
  });
  const relatedPrs = useConsoleResource(
    caches.relatedPrs,
    boardListsRelatedPullRequests ? resourceKey : null,
    boardListsRelatedPullRequests ? url : null,
    EMPTY_RELATED,
    undefined,
    false,
  );
  const relatedPullRequests = boardListsRelatedPullRequests
    ? relatedPrs.data
    : EMPTY_RELATED;
  const hasStoredBody = key !== null && caches.body.peek(key) !== undefined;
  const [stableRelatedPullRequests, setStableRelatedPullRequests] =
    useState(relatedPullRequests);
  if (
    stableRelatedPullRequests !== relatedPullRequests &&
    JSON.stringify(stableRelatedPullRequests) !==
      JSON.stringify(relatedPullRequests)
  ) {
    setStableRelatedPullRequests(relatedPullRequests);
  }

  const [relatedViews, setRelatedViews] = useState<
    ConsoleRelatedPullRequestView[]
  >([]);

  useEffect(() => {
    if (isPr || stableRelatedPullRequests.length === 0) {
      setRelatedViews([]);
      return;
    }
    let cancelled = false;
    const initial: ConsoleRelatedPullRequestView[] =
      stableRelatedPullRequests.map((pullRequest) => {
        const storedFiles = caches.files.peek(pullRequest.url);
        const storedCommits = caches.commits.peek(pullRequest.url);
        return {
          pullRequest,
          files: storedFiles ?? EMPTY_FILES,
          filesAreLoading: storedFiles === undefined,
          filesError: null,
          commits: storedCommits ?? EMPTY_COMMITS,
          commitsAreLoading: storedCommits === undefined,
          commitsError: null,
        };
      });
    setRelatedViews(initial);
    if (!storedDetailSettled) {
      return;
    }

    const updateView = (
      prUrl: string,
      patch: Partial<ConsoleRelatedPullRequestView>,
    ): void => {
      if (cancelled) {
        return;
      }
      setRelatedViews((current) =>
        current.map((view) =>
          view.pullRequest.url === prUrl ? { ...view, ...patch } : view,
        ),
      );
    };

    const stopLoads: (() => void)[] = [];
    for (const pullRequest of stableRelatedPullRequests) {
      const relatedKey = pullRequest.url;
      stopLoads.push(
        startLoadWithNetworkRetry<ConsoleChangedFile[]>({
          load: () =>
            sharedConsoleRequestPriorityGate.runForeground(() =>
              caches.files.refresh(relatedKey, pullRequest.url),
            ),
          isUnconfirmedValue: () =>
            caches.files.wasServedFromLocalCopy(pullRequest.url),
          isRetryableFailure: (cause) =>
            isConsoleServerSideFailure(cause) &&
            caches.files.peek(relatedKey) !== undefined,
          onSuccess: (value) =>
            updateView(pullRequest.url, {
              files: value,
              filesAreLoading: false,
              filesError: null,
              filesAreUnconfirmed: caches.files.wasServedFromLocalCopy(
                pullRequest.url,
              ),
            }),
          onFailure: (cause) => {
            const cachedFiles = caches.files.peek(relatedKey);
            updateView(
              pullRequest.url,
              cachedFiles !== undefined
                ? {
                    files: cachedFiles,
                    filesAreLoading: false,
                    filesError: null,
                    filesAreUnconfirmed: true,
                  }
                : {
                    filesAreLoading: false,
                    filesError:
                      cause instanceof Error ? cause.message : String(cause),
                  },
            );
          },
        }).stop,
      );
      stopLoads.push(
        startLoadWithNetworkRetry<ConsoleCommit[]>({
          load: () =>
            sharedConsoleRequestPriorityGate.runForeground(() =>
              caches.commits.refresh(relatedKey, pullRequest.url),
            ),
          isUnconfirmedValue: () =>
            caches.commits.wasServedFromLocalCopy(pullRequest.url),
          isRetryableFailure: (cause) =>
            isConsoleServerSideFailure(cause) &&
            caches.commits.peek(relatedKey) !== undefined,
          onSuccess: (value) =>
            updateView(pullRequest.url, {
              commits: value,
              commitsAreLoading: false,
              commitsError: null,
              commitsAreUnconfirmed: caches.commits.wasServedFromLocalCopy(
                pullRequest.url,
              ),
            }),
          onFailure: (cause) => {
            const cachedCommits = caches.commits.peek(relatedKey);
            updateView(
              pullRequest.url,
              cachedCommits !== undefined
                ? {
                    commits: cachedCommits,
                    commitsAreLoading: false,
                    commitsError: null,
                    commitsAreUnconfirmed: true,
                  }
                : {
                    commitsAreLoading: false,
                    commitsError:
                      cause instanceof Error ? cause.message : String(cause),
                  },
            );
          },
        }).stop,
      );
    }

    return () => {
      cancelled = true;
      for (const stopLoad of stopLoads) {
        stopLoad();
      }
    };
  }, [caches, isPr, stableRelatedPullRequests, storedDetailSettled]);

  const unconfirmedSections = [
    { section: 'item state', isUnconfirmed: state.isUnconfirmedCopy },
    {
      section: 'pull request status',
      isUnconfirmed: isPr && prStatus.isUnconfirmedCopy,
    },
    {
      section: isPr ? 'description' : 'body',
      isUnconfirmed: body.isUnconfirmedCopy,
    },
    { section: 'comments', isUnconfirmed: comments.isUnconfirmedCopy },
    {
      section: 'cross references',
      isUnconfirmed: crossReferences.isUnconfirmedCopy,
    },
    {
      section: 'changed files',
      isUnconfirmed: isPr && files.isUnconfirmedCopy,
    },
    { section: 'commits', isUnconfirmed: isPr && commits.isUnconfirmedCopy },
  ].flatMap(({ section, isUnconfirmed }) => (isUnconfirmed ? [section] : []));

  return {
    unconfirmedSections,
    state: state.data,
    body: body.data,
    bodyIsLoading: body.isLoading,
    bodyIsReadingStoredCopy: body.isReadingStoredCopy,
    bodyError: hasStoredBody ? null : storedDetailReady ? body.error : null,
    comments: comments.data,
    commentsAreLoading: comments.isLoading,
    commentsAreReadingStoredCopy: comments.isReadingStoredCopy,
    commentsError: comments.error,
    crossReferences: crossReferences.data,
    crossReferencesAreLoading: crossReferences.isLoading,
    crossReferencesAreReadingStoredCopy: crossReferences.isReadingStoredCopy,
    crossReferencesError: crossReferences.error,
    files: files.data,
    filesAreLoading: files.isLoading,
    filesError: files.error,
    commits: commits.data,
    commitsAreLoading: commits.isLoading,
    commitsError: commits.error,
    stateError: state.error,
    pullRequestStatus: isPr ? prStatus.data : null,
    pullRequestStatusError: isPr ? prStatus.error : null,
    relatedPullRequests: relatedViews,
    relatedPullRequestsError:
      isPr || !boardListsRelatedPullRequests ? null : relatedPrs.error,
  };
};
