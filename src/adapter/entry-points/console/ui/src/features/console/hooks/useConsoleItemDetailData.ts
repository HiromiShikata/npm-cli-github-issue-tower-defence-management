import { useEffect, useState } from 'react';
import type { ConsoleRelatedPullRequestView } from '../components/detail/ConsoleItemDetail';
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
          next.storedCopySyncedAt = stored.syncedAt;
          next.body = stored.body;
          next.comments = stored.comments.map((comment): ConsoleComment => ({
            id: comment.id,
            author: comment.authorLogin,
            body: comment.body,
            createdAt: comment.createdAt,
          }));
          next.commentsAreComplete = stored.commentsComplete;
          next.relatedPullRequests = stored.relatedOpenPullRequestUrls.map(
            (url): ConsoleRelatedPullRequestView => ({
              pullRequest: {
                url,
                branchName: null,
                createdAt: '',
                isDraft: false,
                isConflicted: false,
                mergeableStatus: 'UNKNOWN',
                isPassedAllCiJob: false,
                isCiStateSuccess: false,
                isResolvedAllReviewComments: false,
                isBranchOutOfDate: false,
                missingRequiredCheckNames: [],
                ciStatusAvailability: 'UNAVAILABLE',
                summary: null,
              },
              files: [],
              filesAreLoading: false,
              filesError: 'PR detail is not stored on this device',
              commits: [],
              commitsAreLoading: false,
              commitsError: 'PR detail is not stored on this device',
            }),
          );
          if (stored.isPr) {
            next.filesError = 'PR detail is not stored on this device';
            next.commitsError = 'PR detail is not stored on this device';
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
  }, [item, pjcode, store, syncVersion]);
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
