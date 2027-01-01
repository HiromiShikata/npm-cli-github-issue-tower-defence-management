import { useMemo } from 'react';
import {
  type ConsoleApiClient,
  createConsoleApiClient,
  createConsoleLocalCopyReaders,
  isConsoleResourceServedFromLocalCopy,
} from '../lib/consoleApi';
import { ResourceCache } from '../lib/resourceCache';
import type {
  ConsoleChangedFile,
  ConsoleComment,
  ConsoleCommit,
  ConsoleCrossReference,
  ConsoleIssueState,
  ConsolePullRequestStatus,
  ConsoleRelatedPullRequest,
} from '../logic/types';

export type ConsoleCaches = {
  body: ResourceCache<string>;
  comments: ResourceCache<ConsoleComment[]>;
  crossReferences: ResourceCache<ConsoleCrossReference[]>;
  files: ResourceCache<ConsoleChangedFile[]>;
  commits: ResourceCache<ConsoleCommit[]>;
  relatedPrs: ResourceCache<ConsoleRelatedPullRequest[]>;
  state: ResourceCache<ConsoleIssueState>;
  prStatus: ResourceCache<ConsolePullRequestStatus>;
  client: ConsoleApiClient;
};

export const useConsoleCaches = (): ConsoleCaches => {
  return useMemo(() => {
    const client = createConsoleApiClient();
    const local = createConsoleLocalCopyReaders();
    const caches: ConsoleCaches = {
      client,
      body: new ResourceCache<string>(
        client.fetchItemBody,
        local.readItemBodyWithAsOf,
        (url) => isConsoleResourceServedFromLocalCopy('/api/itembody', url),
      ),
      comments: new ResourceCache<ConsoleComment[]>(
        client.fetchComments,
        local.readCommentsWithAsOf,
        (url) => isConsoleResourceServedFromLocalCopy('/api/comments', url),
      ),
      crossReferences: new ResourceCache<ConsoleCrossReference[]>(
        client.fetchCrossReferences,
        local.readCrossReferencesWithAsOf,
        (url) =>
          isConsoleResourceServedFromLocalCopy('/api/crossreferences', url),
      ),
      files: new ResourceCache<ConsoleChangedFile[]>(
        client.fetchPrFiles,
        local.readPrFilesWithAsOf,
        (url) => isConsoleResourceServedFromLocalCopy('/api/prfiles', url),
      ),
      commits: new ResourceCache<ConsoleCommit[]>(
        client.fetchPrCommits,
        local.readPrCommitsWithAsOf,
        (url) => isConsoleResourceServedFromLocalCopy('/api/prcommits', url),
      ),
      relatedPrs: new ResourceCache<ConsoleRelatedPullRequest[]>(
        client.fetchRelatedPrs,
        local.readRelatedPrsWithAsOf,
        (url) => isConsoleResourceServedFromLocalCopy('/api/relatedprs', url),
      ),
      state: new ResourceCache<ConsoleIssueState>(
        client.fetchIssueState,
        local.readIssueStateWithAsOf,
        (url) => isConsoleResourceServedFromLocalCopy('/api/issuetitle', url),
      ),
      prStatus: new ResourceCache<ConsolePullRequestStatus>(
        client.fetchPullRequestStatus,
        local.readPullRequestStatusWithAsOf,
        (url) =>
          isConsoleResourceServedFromLocalCopy('/api/pullrequeststatus', url),
      ),
    };
    return caches;
  }, []);
};
