import 'fake-indexeddb/auto';
import { act, fireEvent, render, waitFor } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { ConsoleOfflineSubmitBar } from '../components/operations/ConsoleOfflineSubmitBar';
import { whenPersistedWritesSettled } from '../hooks/consoleActionDelivery';
import { useConsoleActionQueue } from '../hooks/useConsoleActionQueue';
import type { ConsoleCaches } from '../hooks/useConsoleCaches';
import { useConsoleOperations } from '../hooks/useConsoleOperations';
import { durableSubmitQueueStore } from '../lib/durableSubmitQueueStore';
import { ResourceCache } from '../lib/resourceCache';
import type {
  ConsoleChangedFile,
  ConsoleComment,
  ConsoleRelatedPullRequest,
} from '../logic/types';
import * as unsentCommentSendStorage from '../logic/unsentCommentSendStorage';
import {
  consoleChangedFilesFixture,
  consoleListItemsFixture,
  consoleStatusOptionsFixture,
  consoleStoryColorsFixture,
} from '../testing/fixtures';
import { ConsoleItemDetailContainer } from './ConsoleItemDetailContainer';

const issueItem = consoleListItemsFixture[2];
const readDurableSubmits = async (): Promise<
  Array<Record<string, unknown>>
> => {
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

const Harness = () => {
  const queue = useConsoleActionQueue({ projectCode: 'acme' });
  const operations = useConsoleOperations('acme');
  return (
    <>
      <ConsoleItemDetailContainer
        tab="todo-by-human"
        item={issueItem}
        caches={buildCaches()}
        operations={operations}
        statusOptions={consoleStatusOptionsFixture}
        storyOptions={[]}
        agentOptions={[]}
        storyColors={consoleStoryColorsFixture}
        storyName="TDPM Console port"
        overlayStatus={null}
        now={Date.parse('2026-06-19T12:00:00.000Z')}
        pjcode="acme"
        onQueueAction={(input) =>
          queue.enqueue({
            message: 'test action',
            color: 'blue',
            commit: input.commit,
            commitWithActionId: input.commitWithActionId,
            onUncommitted: input.onUncommitted,
            offline: input.offline,
            advance: () => {},
          })
        }
      />
      <ConsoleOfflineSubmitBar
        isOnline={true}
        dataGeneratedAt={null}
        nextCheckAt={null}
        queued={[]}
        failed={queue.consoleFailedSubmits.map((submit) => ({
          id: submit.id,
          label: submit.apiPath === '/api/triage' ? 'Close' : 'Comment',
          reason: submit.failedReason ?? null,
        }))}
        flush={null}
        onRetry={() => {}}
        onRetryAll={() => {}}
        onDiscard={() => {}}
      />
    </>
  );
};

describe('predecessor ordering', () => {
  beforeAll(() => {
    jest.spyOn(XMLHttpRequest.prototype, 'send').mockImplementation(() => {});
  });
  afterAll(() => {
    jest.restoreAllMocks();
  });
  it('sends close within 200 ms of comment acceptance without waiting for completion', async () => {
    jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick'] });
    const oldFetch = global.fetch;
    let acceptedAt = 0;
    let acceptComment: (() => void) | undefined;
    let triageAt = 0;
    let commentId = '';
    let triageBody: Record<string, unknown> = {};
    let triagePredecessor: string | undefined;
    let commentBody: Record<string, unknown> = {};
    let commentStatusRequested = false;
    const response = (body: unknown) =>
      ({
        ok: true,
        status: 200,
        text: async () => JSON.stringify(body),
        json: async () => body,
      }) as Response;
    global.fetch = jest.fn((url: string, init?: RequestInit) => {
      if (url === '/api/comment') {
        commentBody = JSON.parse(String(init?.body));
        commentId = String(commentBody.actionId);
        return new Promise<Response>((resolve) => {
          acceptComment = () => {
            acceptedAt = Date.now();
            resolve(
              response({ ok: true, state: 'in_progress', actionId: commentId }),
            );
          };
        });
      }
      if (url === '/api/actionstatus') {
        commentStatusRequested = true;
        const done = acceptedAt !== 0 && Date.now() >= acceptedAt + 8000;
        return Promise.resolve(
          response(
            done
              ? {
                  state: 'completed',
                  statusCode: 200,
                  result: {
                    ok: true,
                    comment: {
                      id: 1,
                      author: 'a',
                      body: 'hello',
                      createdAt: '2026-01-01T00:00:00Z',
                    },
                  },
                }
              : { state: 'in_progress' },
          ),
        );
      }
      if (url === '/api/triage') {
        triageAt = Date.now();
        triageBody = JSON.parse(String(init?.body));
        triagePredecessor = (init?.headers as Record<string, string>)?.[
          'x-console-predecessor-action-id'
        ];
        return Promise.resolve(response({ ok: true }));
      }
      return Promise.resolve(response({ ok: true }));
    }) as unknown as typeof fetch;
    const view = render(
      <DurableSubmitQueueHarness
        tab="todo-by-human"
        item={issueItem}
        storyOptions={[]}
        agentOptions={[]}
      />,
    );
    try {
      fireEvent.change(view.getByPlaceholderText('Leave a comment…'), {
        target: { value: 'hello' },
      });
      fireEvent.click(view.getByText('Comment & Close'));
      await waitFor(async () =>
        expect(await readDurableSubmits()).toHaveLength(2),
      );
      await act(async () => {
        await jest.advanceTimersByTimeAsync(5000);
      });
      expect(acceptComment).toBeDefined();
      await act(async () => {
        acceptComment?.();
      });
      expect(acceptedAt).not.toBe(0);
      expect(commentBody.acceptsInProgress).toBe(true);
      expect(commentStatusRequested).toBe(true);
      await act(async () => {
        await jest.advanceTimersByTimeAsync(200);
      });
      expect(triageAt).not.toBe(0);
      expect(triageAt - acceptedAt).toBeLessThanOrEqual(200);
      expect(triageBody).not.toHaveProperty('predecessorActionId');
      expect(triagePredecessor).toBe(commentId);
    } finally {
      view.unmount();
      global.fetch = oldFetch;
      jest.useRealTimers();
    }
  });

  it.each([
    { press: 'Comment & Close', count: 2 },
    { press: 'Comment', count: 1 },
  ])(
    'resends after a cut for $press and holds any successor until acceptance',
    async ({ press, count }) => {
      jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick'] });
      const oldFetch = global.fetch;
      const writes: Array<{
        path: string;
        body: Record<string, unknown>;
        predecessor: string | undefined;
        at: number;
      }> = [];
      let acceptComment: (() => void) | undefined;
      const response = (body: unknown) =>
        ({
          ok: true,
          status: 200,
          text: async () => JSON.stringify(body),
          json: async () => body,
        }) as Response;
      global.fetch = jest.fn((url: string, init?: RequestInit) => {
        if (url === '/api/actionstatus')
          return Promise.resolve(response({ state: 'in_progress' }));
        if (url === '/api/comment' || url === '/api/triage') {
          const body = JSON.parse(String(init?.body)) as Record<
            string,
            unknown
          >;
          writes.push({
            path: url,
            body,
            predecessor: (init?.headers as Record<string, string>)?.[
              'x-console-predecessor-action-id'
            ],
            at: Date.now(),
          });
          if (url === '/api/comment' && writes.length === 1)
            return Promise.reject(new TypeError('Failed to fetch'));
          if (url === '/api/comment') {
            return new Promise<Response>((resolve) => {
              acceptComment = () =>
                resolve(
                  response({
                    ok: true,
                    state: 'in_progress',
                    actionId: body.actionId,
                  }),
                );
            });
          }
        }
        return Promise.resolve(response({ ok: true }));
      }) as unknown as typeof fetch;
      const view = render(
        <DurableSubmitQueueHarness
          tab="todo-by-human"
          item={issueItem}
          storyOptions={[]}
          agentOptions={[]}
        />,
      );
      try {
        fireEvent.change(view.getByPlaceholderText('Leave a comment…'), {
          target: { value: 'hello' },
        });
        fireEvent.click(view.getByText(press));
        await act(async () => {
          await whenPersistedWritesSettled();
        });
        for (
          let elapsed = 0;
          elapsed < 6000 && writes.length === 0;
          elapsed += 100
        ) {
          await act(async () => {
            await jest.advanceTimersByTimeAsync(100);
          });
        }
        if (count === 2) {
          expect(writes.map((write) => write.path)).toEqual(['/api/comment']);
          const remainingBeforeRetry = 999 - (Date.now() - writes[0].at);
          expect(remainingBeforeRetry).toBeGreaterThanOrEqual(0);
          await act(async () => {
            await jest.advanceTimersByTimeAsync(remainingBeforeRetry);
          });
          expect(writes.map((write) => write.path)).toEqual(['/api/comment']);
          await act(async () => {
            await jest.advanceTimersByTimeAsync(1);
          });
        }
        expect(writes.map((write) => write.path)).toEqual([
          '/api/comment',
          '/api/comment',
        ]);
        expect(writes[1].at - writes[0].at).toBe(count === 2 ? 1000 : 0);
        expect(writes[1].body.actionId).toBe(writes[0].body.actionId);
        expect(writes[1].predecessor).toBeUndefined();
        expect(acceptComment).toBeDefined();
        await act(async () => {
          acceptComment?.();
        });
        await act(async () => {
          await jest.advanceTimersByTimeAsync(200);
        });
        if (count === 2) {
          expect(writes.map((write) => write.path)).toEqual([
            '/api/comment',
            '/api/comment',
            '/api/triage',
          ]);
          expect(writes[2].predecessor).toBe(writes[0].body.actionId);
          expect(writes[2].body).not.toHaveProperty('predecessorActionId');
        } else {
          expect(writes.map((write) => write.path)).toEqual([
            '/api/comment',
            '/api/comment',
          ]);
        }
      } finally {
        view.unmount();
        global.fetch = oldFetch;
        jest.useRealTimers();
      }
    },
  );

  it('does not send close before comment acceptance arrives', async () => {
    jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick'] });
    const oldFetch = global.fetch;
    let commentRequested = false;
    let closeRequested = false;
    global.fetch = jest.fn((url: string) => {
      if (url === '/api/comment') {
        commentRequested = true;
        return new Promise<Response>(() => {});
      }
      if (url === '/api/triage') closeRequested = true;
      return Promise.resolve({
        ok: true,
        status: 200,
        text: async () => '{}',
        json: async () => ({}),
      } as Response);
    }) as unknown as typeof fetch;
    const view = render(
      <DurableSubmitQueueHarness
        tab="todo-by-human"
        item={issueItem}
        storyOptions={[]}
        agentOptions={[]}
      />,
    );
    try {
      fireEvent.change(view.getByPlaceholderText('Leave a comment…'), {
        target: { value: 'hello' },
      });
      fireEvent.click(view.getByText('Comment & Close'));
      await waitFor(async () =>
        expect(await readDurableSubmits()).toHaveLength(2),
      );
      await act(async () => {
        await jest.advanceTimersByTimeAsync(6000);
      });
      expect(commentRequested).toBe(true);
      expect(closeRequested).toBe(false);
    } finally {
      view.unmount();
      global.fetch = oldFetch;
      jest.useRealTimers();
    }
  });

  it.each([
    { operation: 'Confirmed & Close', paths: ['/api/comment', '/api/triage'] },
    {
      operation: 'Reactivation Trigger',
      paths: ['/api/setdependedissueurl', '/api/triage'],
    },
  ])(
    'sends the next $operation write promptly after acceptance with its predecessor ID',
    async ({ operation, paths }) => {
      jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick'] });
      const oldFetch = global.fetch;
      const writes: Array<{
        path: string;
        body: Record<string, unknown>;
        predecessor: string | undefined;
        at: number;
      }> = [];
      let acceptFirst: (() => void) | undefined;
      let acceptedAt = 0;
      const response = (body: unknown) =>
        ({
          ok: true,
          status: 200,
          text: async () => JSON.stringify(body),
          json: async () => body,
        }) as Response;
      global.fetch = jest.fn((url: string, init?: RequestInit) => {
        if (url === '/api/actionstatus')
          return Promise.resolve(response({ state: 'in_progress' }));
        if (paths.includes(url)) {
          const body = JSON.parse(String(init?.body)) as Record<
            string,
            unknown
          >;
          writes.push({
            path: url,
            body,
            predecessor: (init?.headers as Record<string, string>)?.[
              'x-console-predecessor-action-id'
            ],
            at: Date.now(),
          });
          if (writes.length === 1) {
            return new Promise<Response>((resolve) => {
              acceptFirst = () => {
                acceptedAt = Date.now();
                resolve(
                  response({
                    ok: true,
                    state: 'in_progress',
                    actionId: body.actionId,
                  }),
                );
              };
            });
          }
          return Promise.resolve(response({ ok: true }));
        }
        return Promise.resolve(response({ ok: true }));
      }) as unknown as typeof fetch;
      const view = render(
        <DurableSubmitQueueHarness
          tab="todo-by-human"
          item={issueItem}
          storyOptions={[]}
          agentOptions={[]}
        />,
      );
      try {
        if (operation === 'Confirmed & Close') {
          fireEvent.click(view.getByText('Confirmed & Close'));
        } else {
          fireEvent.click(
            view.getByRole('button', { name: 'Reactivation Trigger' }),
          );
          const dialog = view.getByRole('dialog', {
            name: 'Reactivation Trigger',
          });
          fireEvent.change(
            dialog.querySelector('textarea') as HTMLTextAreaElement,
            { target: { value: 'https://github.com/example/repo/issues/11' } },
          );
          fireEvent.change(
            dialog.querySelector('input[type="date"]') as HTMLInputElement,
            { target: { value: '2026-12-15' } },
          );
          fireEvent.click(view.getByRole('button', { name: 'Save' }));
        }
        await waitFor(async () =>
          expect(await readDurableSubmits()).toHaveLength(2),
        );
        await act(async () => {
          await jest.advanceTimersByTimeAsync(5000);
        });
        expect(writes.map((write) => write.path)).toEqual([paths[0]]);
        expect(writes[0].body.acceptsInProgress).toBe(true);
        expect(writes[0].body.predecessorActionId).toBeUndefined();
        expect(acceptFirst).toBeDefined();
        await act(async () => {
          acceptFirst?.();
        });
        await act(async () => {
          await jest.advanceTimersByTimeAsync(200);
        });
        expect(writes.map((write) => write.path)).toEqual(paths);
        expect(writes[1].at - acceptedAt).toBeLessThanOrEqual(200);
        expect(writes[1].body).not.toHaveProperty('predecessorActionId');
        expect(writes[1].predecessor).toBe(writes[0].body.actionId);
      } finally {
        view.unmount();
        global.fetch = oldFetch;
        jest.useRealTimers();
      }
    },
  );

  it('reports close as failed and restores the draft when the accepted comment fails', async () => {
    jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick'] });
    const oldFetch = global.fetch;
    const restoreDraft = jest.spyOn(
      unsentCommentSendStorage,
      'restoreUnsentCommentSend',
    );
    const recordDraft = jest.spyOn(
      unsentCommentSendStorage,
      'recordUnsentCommentSend',
    );
    let commentId = '';
    let releaseFailure: (() => void) | undefined;
    const pendingStatusResponses: Array<(response: Response) => void> = [];
    let releasedStatusResponse: Response | undefined;
    const githubWrites: string[] = [];
    const response = (body: unknown) =>
      ({
        ok: true,
        status: 200,
        text: async () => JSON.stringify(body),
        json: async () => body,
      }) as Response;
    global.fetch = jest.fn((url: string, init?: RequestInit) => {
      if (url === '/api/comment') {
        const body = JSON.parse(String(init?.body));
        commentId = String(body.actionId);
        return Promise.resolve(
          response({ ok: true, state: 'in_progress', actionId: commentId }),
        );
      }
      if (url === '/api/actionstatus') {
        if (releasedStatusResponse)
          return Promise.resolve(releasedStatusResponse);
        return new Promise<Response>((resolve) => {
          pendingStatusResponses.push(resolve);
          releaseFailure = () => {
            releasedStatusResponse = response({
              ok: true,
              state: 'failed',
              statusCode: 500,
              error: 'Comment rejected',
            });
            for (const pending of pendingStatusResponses.splice(0)) {
              pending(releasedStatusResponse);
            }
          };
        });
      }
      if (url === '/api/triage') {
        if (
          (init?.headers as Record<string, string>)?.[
            'x-console-predecessor-action-id'
          ] === commentId
        ) {
          return Promise.resolve(
            response({
              ok: true,
              state: 'failed',
              error: 'Predecessor failed',
            }),
          );
        }
        githubWrites.push('close');
      }
      return Promise.resolve(response({ ok: true }));
    }) as unknown as typeof fetch;
    const view = render(<Harness />);
    try {
      fireEvent.change(view.getByPlaceholderText('Leave a comment…'), {
        target: { value: 'Keep this draft' },
      });
      fireEvent.click(view.getByText('Comment & Close'));
      await waitFor(async () =>
        expect(await readDurableSubmits()).toHaveLength(2),
      );
      await act(async () => {
        await jest.advanceTimersByTimeAsync(5000);
      });
      expect(releaseFailure).toBeDefined();
      await act(async () => {
        releaseFailure?.();
        await jest.advanceTimersByTimeAsync(1000);
      });
      expect(githubWrites).toEqual([]);
      expect(view.getByText('Close')).toBeInTheDocument();
      const unsentSendId = recordDraft.mock.results[0]?.value;
      expect(unsentSendId).toEqual(expect.any(String));
      expect(restoreDraft).toHaveBeenCalledWith(unsentSendId);
    } finally {
      view.unmount();
      restoreDraft.mockRestore();
      recordDraft.mockRestore();
      global.fetch = oldFetch;
      jest.useRealTimers();
    }
  });
});
