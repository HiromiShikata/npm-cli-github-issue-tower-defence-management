import 'fake-indexeddb/auto';
import { act, fireEvent, render, waitFor } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { whenPersistedWritesSettled } from '../hooks/consoleActionDelivery';
import { useConsoleActionQueue } from '../hooks/useConsoleActionQueue';
import type { ConsoleCaches } from '../hooks/useConsoleCaches';
import { useConsoleOperations } from '../hooks/useConsoleOperations';
import { durableSubmitQueueStore } from '../lib/durableSubmitQueueStore';
import { ResourceCache } from '../lib/resourceCache';
import type { ConsoleChangedFile, ConsoleComment, ConsoleRelatedPullRequest } from '../logic/types';
import { consoleChangedFilesFixture, consoleListItemsFixture, consoleStatusOptionsFixture, consoleStoryColorsFixture } from '../testing/fixtures';
import { ConsoleItemDetailContainer } from './ConsoleItemDetailContainer';

const issueItem = consoleListItemsFixture[2];
const readDurableSubmits = async (): Promise<Array<Record<string, unknown>>> => {
  await whenPersistedWritesSettled();
  return durableSubmitQueueStore.listActions();
};

type CachesOverrides = {
  relatedPrs?: ConsoleRelatedPullRequest[];
  prFiles?: ConsoleChangedFile[];
  relatedPrsNeverResolve?: boolean;
  body?: string;
  comments?: (ConsoleComment & { id: number })[];
};

const buildCaches = (overrides: CachesOverrides = {}): ConsoleCaches => {
  const client = {
    fetchItemBody: async () => overrides.body ?? '# body',
    fetchCrossReferences: async () => [],
    fetchComments: async () => overrides.comments ?? [],
    fetchPrFiles: async () => overrides.prFiles ?? [],
    fetchPrCommits: async () => [],
    fetchRelatedPrs: async () =>
      overrides.relatedPrsNeverResolve === true
        ? new Promise<ConsoleRelatedPullRequest[]>(() => {})
        : (overrides.relatedPrs ?? []),
    fetchIssueState: async () => ({
      state: 'open',
      merged: false,
      isPullRequest: true,
      title: 'Container fixture title',
      stateReason: '',
    }),
    fetchPullRequestStatus: async () => ({
      found: true,
      isConflicted: false,
      mergeableStatus: 'MERGEABLE' as const,
      isPassedAllCiJob: true,
      isCiStateSuccess: true,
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

type ItemDetailProps = ComponentProps<typeof ConsoleItemDetailContainer>;

const DurableSubmitQueueHarness = ({
  tab,
  item,
  storyOptions,
  agentOptions,
}: Pick<ItemDetailProps, 'tab' | 'item' | 'storyOptions' | 'agentOptions'>) => {
  const actionQueue = useConsoleActionQueue({
    projectCode: 'acme',
  });
  const operations = useConsoleOperations('acme');
  return (
    <ConsoleItemDetailContainer
      tab={tab}
      item={item}
      caches={buildCaches({
        prFiles: tab === 'prs' ? consoleChangedFilesFixture : [],
      })}
      operations={operations}
      statusOptions={consoleStatusOptionsFixture}
      storyOptions={storyOptions}
      agentOptions={agentOptions}
      storyColors={consoleStoryColorsFixture}
      storyName="TDPM Console port"
      overlayStatus={null}
      now={Date.parse('2026-06-19T12:00:00.000Z')}
      onQueueAction={(input) => {
        actionQueue.enqueue({
          message: 'test action',
          color: 'blue',
          commit: input.commit,
          commitWithActionId: input.commitWithActionId,
          onUncommitted: input.onUncommitted,
          offline: input.offline,
          advance: () => {},
        });
      }}
      pjcode="acme"
    />
  );
};

describe('predecessor ordering', () => {
  it('sends close within 200 ms of comment acceptance without waiting for completion', async () => {
    jest.useFakeTimers({doNotFake:['setImmediate', 'nextTick']});
    const oldFetch = global.fetch;
    let acceptedAt = 0;
    let triageAt = 0;
    let commentId = '';
    let triageBody: Record<string, unknown> = {};
    const response = (body: unknown) => ({ok: true, status: 200, text: async () => JSON.stringify(body), json: async () => body}) as Response;
    global.fetch = jest.fn((url: string, init?: RequestInit) => {
      if (url === '/api/comment') {
        commentId = JSON.parse(String(init?.body)).actionId;
        return new Promise<Response>(resolve => setTimeout(() => {
          acceptedAt = Date.now();
          resolve(response({ok:true,state:'in_progress',actionId:commentId}));
        }, 50));
      }
      if (url === '/api/actionstatus') {
        const done = acceptedAt !== 0 && Date.now() >= acceptedAt + 8000;
        return Promise.resolve(response(done ? {state:'completed',statusCode:200,result:{ok:true,comment:{id:1,author:'a',body:'hello',createdAt:'2026-01-01T00:00:00Z'}}} : {state:'in_progress'}));
      }
      if (url === '/api/triage') {
        triageAt = Date.now();
        triageBody = JSON.parse(String(init?.body));
        return Promise.resolve(response({ok:true}));
      }
      return Promise.resolve(response({ok:true}));
    }) as unknown as typeof fetch;
    const view = render(<DurableSubmitQueueHarness tab="todo-by-human" item={issueItem} storyOptions={[]} agentOptions={[]} />);
    try {
      fireEvent.change(view.getByPlaceholderText('Leave a comment…'), {target:{value:'hello'}});
      fireEvent.click(view.getByText('Comment & Close'));
      await waitFor(async () => expect(await readDurableSubmits()).toHaveLength(2));
      await act(async () => { await jest.advanceTimersByTimeAsync(5000); });
      await act(async () => { await jest.advanceTimersByTimeAsync(50); });
      expect(acceptedAt).not.toBe(0);
      await act(async () => { await jest.advanceTimersByTimeAsync(200); });
      expect(triageAt).not.toBe(0);
      expect(triageAt - acceptedAt).toBeLessThanOrEqual(200);
      expect(triageBody.predecessorActionId).toBe(commentId);
    } finally { view.unmount(); global.fetch = oldFetch; jest.useRealTimers(); }
  });
});
