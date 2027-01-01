import 'fake-indexeddb/auto';
import { act, renderHook, waitFor } from '@testing-library/react';
import { syncConsoleProjectDetails } from '../lib/consoleDetailSync';
import {
  readStoredConsoleDetail,
  writeConsoleDetails,
} from '../lib/consoleDeviceStore';
import { seedConsoleItemDetailMemory } from '../lib/consoleItemDetailMemory';
import { consoleStoredPayloadKey } from '../lib/consoleStoredItemDetail';
import { ResourceCache } from '../lib/resourceCache';
import type { ConsoleComment, ConsoleListItem } from '../logic/types';
import type { ConsoleCaches } from './useConsoleCaches';
import { useConsoleItemDetailData } from './useConsoleItemDetailData';

const pullRequestItem = {
  repo: 'o/r',
  number: 1,
  title: 'Pull request',
  url: 'https://github.com/o/r/pull/1',
  nameWithOwner: 'o/r',
  projectItemId: 'PVTI_newer_copy',
  itemId: 'PVTI_newer_copy',
  isPr: true,
  relatedOpenPullRequestUrls: [],
  story: 'Story',
  status: null,
  agent: null,
  nextActionDate: null,
  nextActionHour: null,
  dependedIssueUrls: [],
  labels: [],
  createdAt: '2026-01-01T00:00:00.000Z',
} as unknown as ConsoleListItem;

const oldComment: ConsoleComment = {
  id: 1,
  author: 'a',
  body: 'old',
  createdAt: '2026-01-01T00:00:00.000Z',
};
const newComment: ConsoleComment = { ...oldComment, body: 'new' };

const failingResource = () =>
  new ResourceCache(async () => {
    throw new Error('offline');
  });

const buildCachesWithFailingNetwork = (): ConsoleCaches =>
  ({
    client: {},
    body: failingResource(),
    comments: failingResource(),
    state: failingResource(),
    crossReferences: failingResource(),
    files: failingResource(),
    commits: failingResource(),
    prStatus: failingResource(),
    relatedPrs: failingResource(),
  }) as unknown as ConsoleCaches;

const commentsPayload = (comments: ConsoleComment[]) => ({
  [consoleStoredPayloadKey('/api/comments', pullRequestItem.url)]: {
    comments,
  },
});

describe('useConsoleItemDetailData with a copy the sync stored later', () => {
  it('shows the newer synchronized comments over an older in-memory copy while offline', async () => {
    const pjcode = 'acme-newer-copy-offline';
    seedConsoleItemDetailMemory(pullRequestItem.url, 'old body', [oldComment]);
    await syncConsoleProjectDetails({
      pjcode,
      readRevision: async () => 1,
      writeRevision: async () => undefined,
      replaceAll: async () => undefined,
      deleteDetails: async () => undefined,
      writeDetails: writeConsoleDetails,
      fetchPage: async () => ({
        revision: 2,
        mode: 'delta',
        removedDetails: [],
        nextOffset: null,
        details: [
          {
            projectItemId: pullRequestItem.projectItemId,
            revision: 2,
            detail: { payloads: commentsPayload([newComment]) },
          },
        ],
      }),
      signal: new AbortController().signal,
    });
    expect(
      (await readStoredConsoleDetail(pjcode, pullRequestItem.projectItemId))
        ?.revision,
    ).toBe(2);

    const caches = buildCachesWithFailingNetwork();
    const { result } = renderHook(() =>
      useConsoleItemDetailData(
        caches,
        pullRequestItem,
        'todo-by-human',
        pjcode,
      ),
    );

    await waitFor(() => expect(result.current.comments).toEqual([newComment]));
  });

  it('switches an open item to the newer synchronized comments without reopening it', async () => {
    const pjcode = 'acme-newer-copy-open';
    await writeConsoleDetails(pjcode, [
      {
        projectItemId: pullRequestItem.projectItemId,
        revision: 1,
        detail: { payloads: commentsPayload([oldComment]) },
      },
    ]);
    const caches = buildCachesWithFailingNetwork();
    const { result } = renderHook(() =>
      useConsoleItemDetailData(
        caches,
        pullRequestItem,
        'todo-by-human',
        pjcode,
      ),
    );
    await waitFor(() => expect(result.current.comments).toEqual([oldComment]));

    await act(async () => {
      await writeConsoleDetails(pjcode, [
        {
          projectItemId: pullRequestItem.projectItemId,
          revision: 2,
          detail: { payloads: commentsPayload([newComment]) },
        },
      ]);
    });

    await waitFor(() => expect(result.current.comments).toEqual([newComment]));
  });

  it('keeps a newer live comment when an older stored copy arrives later', async () => {
    const pjcode = 'acme-older-copy-late';
    const liveItem = {
      ...pullRequestItem,
      updatedAt: '2026-01-02T00:00:00.000Z',
    } as ConsoleListItem;
    seedConsoleItemDetailMemory(liveItem.url, 'new body', [newComment]);
    const caches = buildCachesWithFailingNetwork();
    const { result } = renderHook(() =>
      useConsoleItemDetailData(caches, liveItem, 'todo-by-human', pjcode),
    );
    await waitFor(() => expect(result.current.comments).toEqual([newComment]));

    await act(async () => {
      await writeConsoleDetails(pjcode, [
        {
          projectItemId: liveItem.projectItemId,
          revision: 1,
          detail: {
            sourceUpdatedAt: '2026-01-01T00:00:00.000Z',
            payloads: commentsPayload([oldComment]),
          },
        },
      ]);
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 100));
    });

    expect(result.current.comments).toEqual([newComment]);
  });
});
