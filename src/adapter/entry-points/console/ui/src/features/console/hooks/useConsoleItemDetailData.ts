import { useEffect, useState } from 'react';
import type { ConsoleRelatedPullRequestView } from '../components/detail/ConsoleItemDetail';
import {
  parseCommits,
  parseFiles,
  parsePullRequestStatus,
} from '../lib/consoleApi';
import {
  CONSOLE_OFFLINE_SYNC_EVENT,
  type ConsoleOfflineStore,
} from '../lib/consoleOfflineStore';
import { readItemDetailByUrl } from '../lib/consoleScreenReads';
import type {
  ConsoleChangedFile,
  ConsoleComment,
  ConsoleCommit,
  ConsoleCrossReference,
  ConsoleIssueState,
  ConsoleListItem,
  ConsolePullRequestStatus,
  ConsoleRelatedPullRequest,
} from '../logic/types';
import type { ConsoleCaches } from './useConsoleCaches';

export type ConsoleItemDetailData = {
  state: ConsoleIssueState | null;
  body: string;
  bodyIsLoading: boolean;
  bodyIsReadingStoredCopy: boolean;
  bodyError: string | null;
  storedCopySyncedAt: string | null;
  comments: ConsoleComment[];
  commentsAreLoading: boolean;
  commentsAreReadingStoredCopy: boolean;
  commentsError: string | null;
  commentsAreComplete: boolean;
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

const emptyDetail = (item: ConsoleListItem | null): ConsoleItemDetailData => ({
  state:
    item === null
      ? null
      : {
          state: item.isClosed ? 'closed' : 'open',
          merged: false,
          isPullRequest: item.isPr,
          title: item.title,
          stateReason: '',
        },
  body: '',
  bodyIsLoading: false,
  bodyIsReadingStoredCopy: false,
  bodyError: null,
  storedCopySyncedAt: null,
  comments: [],
  commentsAreLoading: false,
  commentsAreReadingStoredCopy: false,
  commentsError: null,
  commentsAreComplete: true,
  crossReferences: [],
  crossReferencesAreLoading: false,
  crossReferencesAreReadingStoredCopy: false,
  crossReferencesError: null,
  files: [],
  filesAreLoading: false,
  filesError: null,
  commits: [],
  commitsAreLoading: false,
  commitsError: null,
  stateError: null,
  pullRequestStatus: null,
  pullRequestStatusError: null,
  relatedPullRequests: [],
  relatedPullRequestsError: null,
  unconfirmedSections: [],
});

export const useConsoleItemDetailData = (
  _caches: ConsoleCaches,
  item: ConsoleListItem | null,
  _tab?: string | null,
  store?: ConsoleOfflineStore | null,
  pjcode?: string,
): ConsoleItemDetailData => {
  const [detail, setDetail] = useState<ConsoleItemDetailData>(() =>
    emptyDetail(item),
  );
  const [syncVersion, setSyncVersion] = useState(0);
  useEffect(() => {
    if (syncVersion < 0) return;
    let active = true;
    const read = async (): Promise<void> => {
      const next = emptyDetail(item);
      if (
        store !== null &&
        store !== undefined &&
        pjcode !== undefined &&
        item !== null
      ) {
        const stored = await readItemDetailByUrl(store, pjcode, item.url);
        if (stored !== null) {
          const syncMeta =
            typeof store.readSyncMeta === 'function'
              ? await store.readSyncMeta(pjcode)
              : null;
          next.storedCopySyncedAt = syncMeta?.syncedAt ?? stored.syncedAt;
          next.body = stored.body;
          next.comments = stored.comments.map((comment): ConsoleComment => ({
            id: comment.id,
            author: comment.authorLogin,
            body: comment.body,
            createdAt: comment.createdAt,
          }));
          next.commentsAreComplete = stored.commentsComplete;
          next.relatedPullRequests = stored.relatedOpenPullRequestUrls.map(
            (url): ConsoleRelatedPullRequestView => {
              const info = stored.pullRequests?.[url];
              const status =
                info === undefined ? null : parsePullRequestStatus(info.status);
              return {
                pullRequest: {
                  url,
                  branchName: null,
                  createdAt: '',
                  isDraft: false,
                  isConflicted: status?.isConflicted ?? false,
                  mergeableStatus: status?.mergeableStatus ?? 'UNKNOWN',
                  isPassedAllCiJob: status?.isPassedAllCiJob ?? false,
                  isCiStateSuccess: status?.isCiStateSuccess ?? false,
                  isResolvedAllReviewComments: false,
                  isBranchOutOfDate: status?.isBranchOutOfDate ?? false,
                  missingRequiredCheckNames:
                    status?.missingRequiredCheckNames ?? [],
                  ciStatusAvailability:
                    status === null ? 'UNAVAILABLE' : 'AVAILABLE',
                  summary: null,
                },
                files: info === undefined ? [] : parseFiles(info.files),
                filesAreLoading: false,
                filesError: info === undefined ? 'Available when online' : null,
                commits: info === undefined ? [] : parseCommits(info.commits),
                commitsAreLoading: false,
                commitsError:
                  info === undefined ? 'Available when online' : null,
              };
            },
          );
          if (
            !stored.isPr &&
            stored.relatedOpenPullRequestUrls.length > 0 &&
            (typeof navigator === 'undefined' || navigator.onLine !== false)
          ) {
            try {
              const relatedPullRequests = await _caches.client.fetchRelatedPrs(
                item.url,
              );
              next.relatedPullRequests = await Promise.all(
                relatedPullRequests.map(
                  async (
                    pullRequest: ConsoleRelatedPullRequest,
                  ): Promise<ConsoleRelatedPullRequestView> => {
                    const [files, commits] = await Promise.all([
                      _caches.client.fetchPrFiles(pullRequest.url),
                      _caches.client.fetchPrCommits(pullRequest.url),
                    ]);
                    return {
                      pullRequest,
                      files,
                      filesAreLoading: false,
                      filesError: null,
                      commits,
                      commitsAreLoading: false,
                      commitsError: null,
                    };
                  },
                ),
              );
            } catch (cause: unknown) {
              const message =
                cause instanceof Error ? cause.message : String(cause);
              next.relatedPullRequestsError = message;
            }
          }
          const ownPullRequestInfo = stored.isPr
            ? stored.pullRequests?.[item.url]
            : undefined;
          if (ownPullRequestInfo !== undefined) {
            next.files = parseFiles(ownPullRequestInfo.files);
            next.commits = parseCommits(ownPullRequestInfo.commits);
            next.pullRequestStatus = parsePullRequestStatus(
              ownPullRequestInfo.status,
            );
          } else if (stored.isPr) {
            if (
              typeof navigator !== 'undefined' &&
              navigator.onLine === false
            ) {
              next.filesError = 'Available when online';
              next.commitsError = 'Available when online';
              next.pullRequestStatusError = 'Available when online';
            } else {
              next.filesAreLoading = true;
              next.commitsAreLoading = true;
              next.pullRequestStatus = null;
              next.pullRequestStatusError = null;
              try {
                const [files, commits, pullRequestStatus] = await Promise.all([
                  _caches.client.fetchPrFiles(item.url),
                  _caches.client.fetchPrCommits(item.url),
                  _caches.client.fetchPullRequestStatus(item.url),
                ]);
                next.files = files;
                next.commits = commits;
                next.pullRequestStatus = pullRequestStatus;
              } catch (cause: unknown) {
                const message =
                  cause instanceof Error ? cause.message : String(cause);
                next.filesError = message;
                next.commitsError = message;
                next.pullRequestStatusError = message;
              }
              next.filesAreLoading = false;
              next.commitsAreLoading = false;
            }
          }
        } else {
          next.bodyError = 'No copy on this device yet';
          next.commentsError = 'No copy on this device yet';
        }
      } else if (item !== null) {
        next.bodyError = 'No copy on this device yet';
        next.commentsError = 'No copy on this device yet';
      }
      if (active) setDetail(next);
    };
    void read();
    return () => {
      active = false;
    };
  }, [
    _caches.client.fetchPrFiles,
    _caches.client.fetchPrCommits,
    _caches.client.fetchPullRequestStatus,
    _caches.client.fetchRelatedPrs,
    item,
    pjcode,
    store,
    syncVersion,
  ]);
  useEffect(() => {
    if (store === null || store === undefined || pjcode === undefined) return;
    if (typeof store.subscribe === 'function')
      return store.subscribe(() => setSyncVersion((current) => current + 1));
    const onSync = (event: Event): void => {
      const eventDetail = (event as CustomEvent<{ pjcode?: string }>).detail;
      if (eventDetail?.pjcode === pjcode)
        setSyncVersion((current) => current + 1);
    };
    window.addEventListener(CONSOLE_OFFLINE_SYNC_EVENT, onSync);
    return () => window.removeEventListener(CONSOLE_OFFLINE_SYNC_EVENT, onSync);
  }, [pjcode, store]);
  return detail;
};
