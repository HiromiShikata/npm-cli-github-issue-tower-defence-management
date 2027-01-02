import { act, renderHook } from '@testing-library/react';
import { createConsoleApiClient } from '../lib/consoleApi';
import { ResourceCache } from '../lib/resourceCache';
import type {
  ConsoleComment,
  ConsoleIssueState,
  ConsoleListItem,
  ConsolePullRequestStatus,
} from '../logic/types';
import { consoleListItemsFixture } from '../testing/fixtures';
import type { ConsoleCaches } from './useConsoleCaches';
import { useConsoleOperations } from './useConsoleOperations';

const buildCaches = (comments: ConsoleComment[] = []): ConsoleCaches => ({
  client: createConsoleApiClient(),
  body: new ResourceCache(async () => 'unused body'),
  comments: new ResourceCache<ConsoleComment[]>(async () => comments),
  crossReferences: new ResourceCache(async () => []),
  files: new ResourceCache(async () => []),
  commits: new ResourceCache(async () => []),
  relatedPrs: new ResourceCache(async () => []),
  state: new ResourceCache<ConsoleIssueState>(async () => ({
    state: 'unused state',
    merged: false,
    isPullRequest: false,
    title: 'unused title',
    stateReason: 'unused reason',
  })),
  prStatus: new ResourceCache<ConsolePullRequestStatus>(async () => ({
    found: false,
    isConflicted: false,
    mergeableStatus: 'UNKNOWN',
    isPassedAllCiJob: false,
    isCiStateSuccess: false,
    isBranchOutOfDate: false,
    missingRequiredCheckNames: [],
  })),
});

const renderOperations = (caches: ConsoleCaches) =>
  renderHook(() => useConsoleOperations('acme', caches));

const successfulResponse = (): Response => {
  const response = new Response('{}');
  Object.defineProperties(response, {
    ok: { value: true },
    status: { value: 200 },
  });
  return response;
};

const issueItem: ConsoleListItem = {
  ...consoleListItemsFixture[2],
  title: 'Title shown before editing',
};

describe('useConsoleOperations seen values', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('sends the title shown when an issue rename is pressed', async () => {
    const fetchMock = jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(successfulResponse());
    const { result } = renderOperations(buildCaches());

    await act(async () => {
      await result.current.issueRename(issueItem, 'New title');
    });

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/renameissue',
      expect.objectContaining({
        body: JSON.stringify({
          issueUrl: issueItem.url,
          newTitle: 'New title',
          seenTitle: 'Title shown before editing',
        }),
      }),
    );
  });

  it('sends a cached issue body and omits it when no body is cached', async () => {
    const fetchMock = jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(successfulResponse());
    const cachedCaches = buildCaches();
    await cachedCaches.body.load(
      `${issueItem.repo}#${issueItem.number}`,
      '/body',
    );
    const { result } = renderOperations(cachedCaches);

    await act(async () => {
      await result.current.issueBodyUpdate(issueItem, 'New body');
    });

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/issuebody',
      expect.objectContaining({
        body: JSON.stringify({
          issueUrl: issueItem.url,
          body: 'New body',
          seenBody: 'unused body',
        }),
      }),
    );

    const uncachedCaches = buildCaches();
    const uncachedResult = renderOperations(uncachedCaches);

    await act(async () => {
      await uncachedResult.result.current.issueBodyUpdate(
        issueItem,
        'Another body',
      );
    });

    expect(fetchMock).toHaveBeenLastCalledWith(
      '/api/issuebody',
      expect.objectContaining({
        body: JSON.stringify({
          issueUrl: issueItem.url,
          body: 'Another body',
        }),
      }),
    );
  });

  it('sends a cached comment body and omits it when no comment is cached', async () => {
    const fetchMock = jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(successfulResponse());
    const cachedCaches = buildCaches([
      {
        id: 7,
        author: 'author',
        body: 'Comment shown before editing',
        createdAt: '2026-01-01T00:00:00.000Z',
      },
    ]);
    await cachedCaches.comments.load(
      `${issueItem.repo}#${issueItem.number}`,
      '/comments',
    );
    const { result } = renderOperations(cachedCaches);

    await act(async () => {
      await result.current.issueCommentBodyUpdate(issueItem, 7, 'New comment');
    });

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/issuecommentbody',
      expect.objectContaining({
        body: JSON.stringify({
          issueUrl: issueItem.url,
          commentId: 7,
          body: 'New comment',
          seenCommentBody: 'Comment shown before editing',
        }),
      }),
    );

    const commentCaches = buildCaches();
    const { result: commentResult } = renderOperations(commentCaches);

    await act(async () => {
      await commentResult.current.issueCommentBodyUpdate(
        issueItem,
        7,
        'Another comment',
      );
    });

    expect(fetchMock).toHaveBeenLastCalledWith(
      '/api/issuecommentbody',
      expect.objectContaining({
        body: JSON.stringify({
          issueUrl: issueItem.url,
          commentId: 7,
          body: 'Another comment',
        }),
      }),
    );
  });

  it('sends the comment ids shown when deleting all comments', async () => {
    const fetchMock = jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(successfulResponse());
    const caches = buildCaches([
      {
        id: 7,
        author: 'author',
        body: 'Comment shown before deletion',
        createdAt: '2026-01-01T00:00:00.000Z',
      },
      {
        id: 9,
        author: 'author',
        body: 'Another comment shown before deletion',
        createdAt: '2026-01-01T00:00:01.000Z',
      },
    ]);
    await caches.comments.load(
      `${issueItem.repo}#${issueItem.number}`,
      '/comments',
    );
    const { result } = renderOperations(caches);

    await act(async () => {
      await result.current.deleteAllComments(issueItem);
    });

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/deleteallcomments',
      expect.objectContaining({
        body: JSON.stringify({
          issueUrl: issueItem.url,
          seenCommentIds: [7, 9],
        }),
      }),
    );
  });
});
