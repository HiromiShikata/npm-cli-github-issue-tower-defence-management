import { act, fireEvent, render, waitFor } from '@testing-library/react';
import type { ConsoleCaches } from '../hooks/useConsoleCaches';
import type { ConsoleOperationsApi } from '../hooks/useConsoleOperations';
import { ResourceCache } from '../lib/resourceCache';
import type {
  ConsoleComment,
  ConsoleListItem,
} from '../logic/types';
import {
  consoleAgentOptionsFixture,
  consoleListItemsFixture,
  consoleStatusOptionsFixture,
  consoleStoryColorsFixture,
  consoleStoryOptionsFixture,
} from '../testing/fixtures';
import { ConsoleItemDetailContainer } from './ConsoleItemDetailContainer';

const item = consoleListItemsFixture[2];
const key = `${item.repo}#${item.number}`;
const oldComment: ConsoleComment = {
  id: 1,
  author: 'Reviewer',
  body: 'old comment',
  createdAt: '2026-06-19T10:00:00.000Z',
};
const arrivedComment: ConsoleComment = {
  id: 2,
  author: 'Reviewer',
  body: 'arrived comment',
  createdAt: '2026-06-19T11:00:00.000Z',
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
  addComment: jest.fn(async () => arrivedComment),
  addCommentAndMoveToAwaitingWorkspace: jest.fn(async () => arrivedComment),
  uploadAttachment: jest.fn(async () => ''),
  addInlineReviewComment: jest.fn(async () => {}),
  issueRename: jest.fn(async () => {}),
  deleteAllComments: jest.fn(async () => {}),
  setDependedIssueUrl: jest.fn(async () => {}),
  replaceDependedIssueUrl: jest.fn(async () => {}),
});

const buildCaches = (): ConsoleCaches => {
  let comments = [oldComment];
  const client = {
    fetchItemBody: async () => '# body',
    fetchCrossReferences: async () => [],
    fetchComments: async () => comments,
    fetchPrFiles: async () => [],
    fetchPrCommits: async () => [],
    fetchRelatedPrs: async () => [],
    fetchIssueState: async () => ({
      state: 'open',
      merged: false,
      isPullRequest: false,
      title: item.title,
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
  caches.comments.seed(key, comments);
  caches.body.seed(key, '# body');
  comments = [oldComment, arrivedComment];
  return caches;
};

describe('ConsoleItemDetailContainer comment arrival while drafting', () => {
  it('shows an arrived comment and keeps a non-empty reply draft across the refresh rerender', async () => {
    const caches = buildCaches();
    const view = render(
      <ConsoleItemDetailContainer
        tab="todo-by-human"
        item={item as ConsoleListItem}
        caches={caches}
        operations={buildOperations()}
        statusOptions={consoleStatusOptionsFixture}
        storyOptions={consoleStoryOptionsFixture}
        agentOptions={consoleAgentOptionsFixture}
        storyColors={consoleStoryColorsFixture}
        storyName="Story"
        overlayStatus={null}
        pjcode="acme"
        initialCommentDraft="keep this reply"
        commentDraftRevision={1}
        onQueueAction={jest.fn()}
      />,
    );

    fireEvent.change(view.getByPlaceholderText('Leave a comment…'), {
      target: { value: 'keep this reply' },
    });
    await act(async () => {
      await caches.comments.refresh(key, item.url);
    });
    view.rerender(
      <ConsoleItemDetailContainer
        tab="todo-by-human"
        item={item as ConsoleListItem}
        caches={caches}
        operations={buildOperations()}
        statusOptions={consoleStatusOptionsFixture}
        storyOptions={consoleStoryOptionsFixture}
        agentOptions={consoleAgentOptionsFixture}
        storyColors={consoleStoryColorsFixture}
        storyName="Story"
        overlayStatus={null}
        pjcode="acme"
        initialCommentDraft=""
        commentDraftRevision={2}
        onQueueAction={jest.fn()}
      />,
    );

    await waitFor(() => {
      expect(view.getByText('arrived comment')).toBeInTheDocument();
    });
    expect(view.getByPlaceholderText('Leave a comment…')).toHaveValue(
      'keep this reply',
    );
  });
});
