import { render, waitFor } from '@testing-library/react';
import type { ConsoleCaches } from '../hooks/useConsoleCaches';
import type { ConsoleOperationsApi } from '../hooks/useConsoleOperations';
import { ResourceCache } from '../lib/resourceCache';
import type {
  ConsoleChangedFile,
  ConsoleRelatedPullRequest,
} from '../logic/types';
import {
  consoleListItemsFixture,
  consoleStatusOptionsFixture,
  consoleStoryColorsFixture,
} from '../testing/fixtures';
import { ConsoleItemDetailContainer } from './ConsoleItemDetailContainer';

type IdleCallbackState = { callbacks: Array<() => void> };

jest.mock('../lib/consoleItemDetailPrefetch', () => ({
  ...jest.requireActual('../lib/consoleItemDetailPrefetch'),
  pauseConsoleItemDetailPrefetchForRow: jest.fn(),
  resumeConsoleItemDetailPrefetchForRow: jest.fn(),
}));

jest.mock('../lib/consoleRequestPriorityGate', () => {
  const actual = jest.requireActual('../lib/consoleRequestPriorityGate');
  return {
    ...actual,
    runWhenConsoleForegroundIdle: jest.fn((task: () => void) => {
      const state = globalThis as typeof globalThis & {
        rowPrefetchIdleState: IdleCallbackState;
      };
      state.rowPrefetchIdleState.callbacks.push(task);
      return () => {};
    }),
  };
});

const prefetchMock = jest.requireMock('../lib/consoleItemDetailPrefetch') as {
  pauseConsoleItemDetailPrefetchForRow: jest.Mock;
  resumeConsoleItemDetailPrefetchForRow: jest.Mock;
};

const item = consoleListItemsFixture[2];

const buildCaches = (): ConsoleCaches => {
  const client = {
    fetchItemBody: async () => '# body',
    fetchCrossReferences: async () => [],
    fetchComments: async () => [],
    fetchPrFiles: async (): Promise<ConsoleChangedFile[]> => [],
    fetchPrCommits: async () => [],
    fetchRelatedPrs: async (): Promise<ConsoleRelatedPullRequest[]> => [],
    fetchIssueState: async () => ({
      state: 'open',
      merged: false,
      isPullRequest: false,
      title: 'Fixture title',
      stateReason: '',
    }),
    fetchPullRequestStatus: async () => ({
      found: false,
      isConflicted: false,
      mergeableStatus: 'UNKNOWN' as const,
      isPassedAllCiJob: false,
      isCiStateSuccess: false,
      isBranchOutOfDate: false,
      missingRequiredCheckNames: [],
    }),
  };
  return {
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
};

const buildOperations = (): ConsoleOperationsApi => ({
  reviewPullRequest: jest.fn(async () => {}),
  setNextActionDate: jest.fn(async () => {}),
  setNextActionDateValue: jest.fn(async () => {}),
  setNextActionHourValue: jest.fn(async () => {}),
  setStory: jest.fn(async () => {}),
  setAgent: jest.fn(async () => {}),
  setStatus: jest.fn(async () => {}),
  setInTmuxByHuman: jest.fn(async () => {}),
  closeIssue: jest.fn(async () => {}),
  okAndMoveToAwaitingWorkspace: jest.fn(async () => {}),
  addComment: jest.fn(async () => ({
    id: 1,
    author: 'Fixture',
    body: 'comment body',
    createdAt: '2026-06-19T11:58:00.000Z',
  })),
  addCommentAndMoveToAwaitingWorkspace: jest.fn(async () => ({
    id: 1,
    author: 'Fixture',
    body: 'comment body',
    createdAt: '2026-06-19T11:58:00.000Z',
  })),
  uploadAttachment: jest.fn(async () => ''),
  addInlineReviewComment: jest.fn(async () => {}),
  issueRename: jest.fn(async () => {}),
  deleteAllComments: jest.fn(async () => {}),
  setDependedIssueUrl: jest.fn(async () => {}),
  replaceDependedIssueUrl: jest.fn(async () => {}),
});

describe('ConsoleItemDetailContainer row prefetch resume', () => {
  it('releases a row pause after the opened item foreground work becomes idle', async () => {
    const state: IdleCallbackState = { callbacks: [] };
    Object.assign(globalThis, { rowPrefetchIdleState: state });
    prefetchMock.pauseConsoleItemDetailPrefetchForRow();
    render(
      <ConsoleItemDetailContainer
        pjcode="fixture"
        tab="todo-by-human"
        item={item}
        caches={buildCaches()}
        operations={buildOperations()}
        statusOptions={consoleStatusOptionsFixture}
        storyOptions={[]}
        agentOptions={[]}
        storyColors={consoleStoryColorsFixture}
        storyName="Fixture story"
        overlayStatus={null}
        now={Date.parse('2026-06-19T12:00:00.000Z')}
        onQueueAction={jest.fn()}
      />,
    );
    expect(
      prefetchMock.resumeConsoleItemDetailPrefetchForRow,
    ).not.toHaveBeenCalled();
    expect(state.callbacks.length).toBeGreaterThan(0);
    state.callbacks.forEach((callback) => {
      callback();
    });

    await waitFor(() =>
      expect(
        prefetchMock.resumeConsoleItemDetailPrefetchForRow,
      ).toHaveBeenCalledTimes(1),
    );
  });
});
