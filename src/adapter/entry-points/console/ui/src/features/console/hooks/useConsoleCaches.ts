import { useMemo } from 'react';
import {
  type ConsoleApiClient,
  createConsoleApiClient,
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
    const caches: ConsoleCaches = {
      client,
      body: new ResourceCache(client.fetchItemBody),
      comments: new ResourceCache(client.fetchComments),
      crossReferences: new ResourceCache(client.fetchCrossReferences),
      files: new ResourceCache(client.fetchPrFiles),
      commits: new ResourceCache(client.fetchPrCommits),
      relatedPrs: new ResourceCache(client.fetchRelatedPrs),
      state: new ResourceCache(client.fetchIssueState),
      prStatus: new ResourceCache(client.fetchPullRequestStatus),
    };
    return caches;
  }, []);
};
