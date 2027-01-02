import { useMemo } from 'react';
import {
  type ConsoleApiClient,
  createConsoleApiClient,
  createConsoleLocalCopyReaders,
  getConsoleResourceAsOf,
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
        local.readItemBody,
        (url) => isConsoleResourceServedFromLocalCopy('/api/itembody', url),
        (url) => getConsoleResourceAsOf('/api/itembody', url),
      ),
      comments: new ResourceCache<ConsoleComment[]>(
        client.fetchComments,
        local.readComments,
        (url) => isConsoleResourceServedFromLocalCopy('/api/comments', url),
        (url) => getConsoleResourceAsOf('/api/comments', url),
      ),
      crossReferences: new ResourceCache<ConsoleCrossReference[]>(
        client.fetchCrossReferences,
        local.readCrossReferences,
        (url) =>
          isConsoleResourceServedFromLocalCopy('/api/crossreferences', url),
        (url) => getConsoleResourceAsOf('/api/crossreferences', url),
      ),
      files: new ResourceCache<ConsoleChangedFile[]>(
        client.fetchPrFiles,
        local.readPrFiles,
        (url) => isConsoleResourceServedFromLocalCopy('/api/prfiles', url),
        (url) => getConsoleResourceAsOf('/api/prfiles', url),
      ),
      commits: new ResourceCache<ConsoleCommit[]>(
        client.fetchPrCommits,
        local.readPrCommits,
        (url) => isConsoleResourceServedFromLocalCopy('/api/prcommits', url),
        (url) => getConsoleResourceAsOf('/api/prcommits', url),
      ),
      relatedPrs: new ResourceCache<ConsoleRelatedPullRequest[]>(
        client.fetchRelatedPrs,
        local.readRelatedPrs,
        (url) => isConsoleResourceServedFromLocalCopy('/api/relatedprs', url),
        (url) => getConsoleResourceAsOf('/api/relatedprs', url),
      ),
      state: new ResourceCache<ConsoleIssueState>(
        client.fetchIssueState,
        local.readIssueState,
        (url) => isConsoleResourceServedFromLocalCopy('/api/issuetitle', url),
        (url) => getConsoleResourceAsOf('/api/issuetitle', url),
      ),
      prStatus: new ResourceCache<ConsolePullRequestStatus>(
        client.fetchPullRequestStatus,
        local.readPullRequestStatus,
        (url) =>
          isConsoleResourceServedFromLocalCopy('/api/pullrequeststatus', url),
        (url) => getConsoleResourceAsOf('/api/pullrequeststatus', url),
      ),
    };
    return caches;
  }, []);
};
