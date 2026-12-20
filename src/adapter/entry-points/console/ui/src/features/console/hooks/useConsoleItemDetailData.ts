import { useEffect, useState } from 'react';
import type { ConsoleRelatedPullRequestView } from '../components/detail/ConsoleItemDetail';
import { isConsoleServerSideFailure } from '../lib/consoleApi';
import { itemDetailLoadsRelatedPullRequests } from '../lib/consoleItemDetailResources';
import { sharedConsoleRequestPriorityGate } from '../lib/consoleRequestPriorityGate';
import { openConsoleSyncDatabase } from '../lib/consoleSyncDatabase';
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

export const useConsoleItemDetailData = (
  caches: ConsoleCaches,
  item: ConsoleListItem | null,
  tab?: ConsoleTabName | null,
  pjcode?: string | null,
): ConsoleItemDetailData => {
  const key = item !== null ? `${item.repo}#${item.number}` : null;
  const url = item !== null ? item.url : null;
  const isPr = item?.isPr ?? false;
  const [storedDetailReady, setStoredDetailReady] = useState(
    item === null || typeof item.projectItemId !== 'string',
  );
  const resourceKey =
    pjcode !== null && pjcode !== undefined && !storedDetailReady ? null : key;

  useEffect(() => {
    if (
      item === null ||
      typeof item.projectItemId !== 'string' ||
      pjcode === null ||
      pjcode === undefined
    )
      return;
    let active = true;
    setStoredDetailReady(false);
    void openConsoleSyncDatabase()
      .then((database) =>
        new Promise<unknown>((resolve, reject) => {
          const request = database
            .transaction('details')
            .objectStore('details')
            .getAll();
          request.onsuccess = () =>
            resolve(
              (
                request.result as Array<{
                  pjcode?: string;
                  projectItemId?: string;
                  detail?: unknown;
                }>
              ).find(
                (record) =>
                  record.projectItemId === item.projectItemId &&
                  (pjcode === undefined ||
                    pjcode === null ||
                    record.pjcode === pjcode),
              ),
            );
          request.onerror = () => reject(request.error);
        }).finally(() => database.close()),
      )
      .then((record: unknown) => {
        if (!active || record === null || typeof record !== 'object') return;
        const detail = (record as { detail?: unknown }).detail;
        if (typeof detail !== 'object' || detail === null) return;
        const value = detail as Record<string, unknown>;
        if (typeof value.body === 'string')
          caches.body.seed(key ?? '', value.body);
        if (Array.isArray(value.comments))
          caches.comments.seed(key ?? '', value.comments as ConsoleComment[]);
        if (typeof value.state === 'object' && value.state !== null)
          caches.state.seed(key ?? '', value.state as ConsoleIssueState);
        if (Array.isArray(value.crossReferences))
          caches.crossReferences.seed(
            key ?? '',
            value.crossReferences as ConsoleCrossReference[],
          );
        if (Array.isArray(value.files))
          caches.files.seed(key ?? '', value.files as ConsoleChangedFile[]);
        if (Array.isArray(value.commits))
          caches.commits.seed(key ?? '', value.commits as ConsoleCommit[]);
        if (
          typeof value.pullRequestStatus === 'object' &&
          value.pullRequestStatus !== null
        )
          caches.prStatus.seed(
            key ?? '',
            value.pullRequestStatus as ConsolePullRequestStatus,
          );
        if (Array.isArray(value.relatedPullRequests))
          caches.relatedPrs.seed(
            key ?? '',
            value.relatedPullRequests as ConsoleRelatedPullRequest[],
          );
      })
      .catch((error: unknown) =>
        console.error('Failed to read stored detail', error),
      )
      .finally(() => {
        if (active) setStoredDetailReady(true);
      });
    return () => {
      active = false;
    };
  }, [caches, item, key, pjcode]);

  const body = useConsoleResource(
    caches.body,
    resourceKey,
    url,
    '',
    undefined,
    false,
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
    resourceKey,
    url,
    EMPTY_COMMENTS,
    undefined,
    false,
  );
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

  const [relatedViews, setRelatedViews] = useState<
    ConsoleRelatedPullRequestView[]
  >([]);

  useEffect(() => {
    if (isPr || relatedPullRequests.length === 0) {
      setRelatedViews([]);
      return;
    }
    let cancelled = false;
    const initial: ConsoleRelatedPullRequestView[] = relatedPullRequests.map(
      (pullRequest) => ({
        pullRequest,
        files: EMPTY_FILES,
        filesAreLoading: true,
        filesError: null,
        commits: EMPTY_COMMITS,
        commitsAreLoading: true,
        commitsError: null,
      }),
    );
    setRelatedViews(initial);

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
    for (const pullRequest of relatedPullRequests) {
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
  }, [caches, isPr, relatedPullRequests]);

  const unconfirmedSections = [
    { section: 'item state', isUnconfirmed: state.isUnconfirmedCopy },
    {
      section: 'pull request status',
      isUnconfirmed: isPr && prStatus.isUnconfirmedCopy,
    },
    { section: 'description', isUnconfirmed: body.isUnconfirmedCopy },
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
    bodyError: body.error,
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
