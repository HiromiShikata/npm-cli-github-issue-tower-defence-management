import 'fake-indexeddb/auto';
import { act, fireEvent, render, waitFor } from '@testing-library/react';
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
import {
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

describe('refused steps in multi-write actions', () => {
  beforeAll(() => {
    jest.spyOn(XMLHttpRequest.prototype, 'send').mockImplementation(() => {});
  });
  afterAll(() => jest.restoreAllMocks());

  it('Reactivation Trigger later write refused after first write accepted', async () => {
    jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick'] });
    const oldFetch = global.fetch;
    const writes: string[] = [];
    let releaseFirstWrite: (() => void) | undefined;
    global.fetch = jest.fn((url: string, init?: RequestInit) => {
      if (url === '/api/setdependedissueurl' || url === '/api/triage')
        writes.push(url);
      if (url === '/api/actionstatus') {
        if (writes.includes('/api/triage')) {
          const body = {
            state: 'failed',
            statusCode: 422,
            error: 'comment rejected',
            result: { error: 'comment rejected', commentPosted: false },
          };
          return Promise.resolve({
            ok: true,
            status: 200,
            text: async () => JSON.stringify(body),
            json: async () => body,
          } as Response);
        }
        return new Promise<Response>((resolve) => {
          releaseFirstWrite = () => {
            const body = {
              state: 'completed',
              statusCode: 200,
              result: { ok: true },
            };
            resolve({
              ok: true,
              status: 200,
              text: async () => JSON.stringify(body),
              json: async () => body,
            } as Response);
          };
        });
      }
      const body =
        url === '/api/setdependedissueurl' || url === '/api/triage'
          ? {
              ok: true,
              state: 'in_progress',
              actionId: JSON.parse(String(init?.body)).actionId,
            }
          : { ok: true };
      return Promise.resolve({
        ok: true,
        status: 200,
        text: async () => JSON.stringify(body),
        json: async () => body,
      } as Response);
    }) as unknown as typeof fetch;
    const view = render(<Harness />);
    try {
      fireEvent.click(
        view.getByRole('button', { name: 'Reactivation Trigger' }),
      );
      const dialog = view.getByRole('dialog', { name: 'Reactivation Trigger' });
      fireEvent.change(
        dialog.querySelector('textarea') as HTMLTextAreaElement,
        {
          target: { value: 'https://github.com/example/repo/issues/11' },
        },
      );
      fireEvent.change(
        dialog.querySelector('input[type="date"]') as HTMLInputElement,
        { target: { value: '2026-12-15' } },
      );
      fireEvent.click(view.getByRole('button', { name: 'Save' }));
      await waitFor(async () =>
        expect(await readDurableSubmits()).toHaveLength(2),
      );
      await act(async () => {
        await jest.advanceTimersByTimeAsync(6000);
      });
      expect(releaseFirstWrite).toBeDefined();
      await act(async () => {
        releaseFirstWrite?.();
        await jest.advanceTimersByTimeAsync(6000);
      });
      await waitFor(() => {
        expect(view.container).toHaveTextContent('2 not sent');
      });
      expect(writes).toEqual(['/api/setdependedissueurl', '/api/triage']);
    } finally {
      view.unmount();
      global.fetch = oldFetch;
      jest.useRealTimers();
    }
  });

  it.each([
    { name: 'C2 close refusal after comment succeeds', scenario: 'close' },
  ])('$name', async ({ scenario }) => {
    jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick'] });
    const oldFetch = global.fetch;
    const requests: Array<{ path: string; predecessor?: string }> = [];
    const applied: string[] = [];
    let commentId = '';
    let releaseComment: (() => void) | undefined;
    const pendingStatusResponses: Array<(response: Response) => void> = [];
    let releasedStatusResponse: Response | undefined;
    const response = (body: unknown, status = 200) =>
      ({
        ok: status >= 200 && status < 300,
        status,
        text: async () => JSON.stringify(body),
        json: async () => body,
      }) as Response;
    global.fetch = jest.fn((url: string, init?: RequestInit) => {
      if (url === '/api/comment') {
        commentId = String(JSON.parse(String(init?.body)).actionId);
        requests.push({ path: url });
        return Promise.resolve(
          response({ ok: true, state: 'in_progress', actionId: commentId }),
        );
      }
      if (url === '/api/actionstatus') {
        if (releasedStatusResponse) return Promise.resolve(releasedStatusResponse);
        return new Promise<Response>((resolve) => {
          pendingStatusResponses.push(resolve);
          releaseComment = () => {
            if (scenario === 'close') applied.push('comment');
            releasedStatusResponse = response(
                scenario === 'close'
                  ? {
                      state: 'completed',
                      statusCode: 200,
                      result: {
                        ok: true,
                        comment: {
                          id: 1,
                          author: 'a',
                          body: 'Keep this draft',
                          createdAt: '2026-01-01T00:00:00Z',
                        },
                      },
                    }
                  : {
                      state: 'failed',
                      statusCode: 422,
                      error: 'comment rejected',
                      result: {
                        error: 'comment rejected',
                        commentPosted: false,
                      },
                    },
              );
            for (const pending of pendingStatusResponses.splice(0)) {
              pending(releasedStatusResponse);
            }
          };
        });
      }
      if (url === '/api/triage') {
        const predecessor = (init?.headers as Record<string, string>)?.[
          'x-console-predecessor-action-id'
        ];
        requests.push({ path: url, predecessor });
        if (scenario === 'late')
          return Promise.resolve(
            response({
              ok: true,
              state: 'in_progress',
              actionId: JSON.parse(String(init?.body)).actionId,
            }),
          );
        return Promise.resolve(
          response(
            {
              error:
                scenario === 'close'
                  ? 'close rejected'
                  : 'Predecessor operation failed',
            },
            409,
          ),
        );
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
        await jest.advanceTimersByTimeAsync(5200);
      });
      expect(releaseComment).toBeDefined();
      await act(async () => {
        releaseComment?.();
        await jest.advanceTimersByTimeAsync(1000);
      });
      if (scenario === 'close') {
        expect(view.getByPlaceholderText('Leave a comment…')).not.toHaveValue(
          'Keep this draft',
        );
        expect(requests.map((request) => request.path)).toEqual([
          '/api/comment',
          '/api/triage',
        ]);
        await waitFor(() => {
          expect(view.container).toHaveTextContent('2 not sent');
        });
      }
      expect(applied).toEqual(scenario === 'close' ? ['comment'] : []);
    } finally {
      view.unmount();
      global.fetch = oldFetch;
      jest.useRealTimers();
    }
  });

  it('C1 comment refusal before close', async () => {
    jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick'] });
    const oldFetch = global.fetch;
    const writes: string[] = [];
    global.fetch = jest.fn((url: string) => {
      if (url === '/api/comment' || url === '/api/triage') writes.push(url);
      const body =
        url === '/api/comment'
          ? { error: 'comment rejected', commentPosted: false }
          : { error: 'Predecessor operation failed' };
      return Promise.resolve({
        ok: false,
        status: url === '/api/comment' ? 422 : 409,
        text: async () => JSON.stringify(body),
        json: async () => body,
      } as Response);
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
        await jest.advanceTimersByTimeAsync(6000);
      });
      expect(writes).toEqual(['/api/comment']);
      expect(view.getByPlaceholderText('Leave a comment…')).toHaveValue('');
      expect(view.container).toHaveTextContent('2 not sent');
      expect(
        (await readDurableSubmits()).map(
          ({ apiPath, failedReason, composerDraftBody }) => ({
            apiPath,
            failedReason,
            composerDraftBody,
          }),
        ),
      ).toEqual([
        {
          apiPath: '/api/comment',
          failedReason: 'comment rejected.',
          composerDraftBody: 'Keep this draft',
        },
        {
          apiPath: '/api/triage',
          failedReason: 'comment rejected.',
          composerDraftBody: undefined,
        },
      ]);
    } finally {
      view.unmount();
      global.fetch = oldFetch;
      jest.useRealTimers();
    }
  });

  it('C4 comment refusal after acceptance', async () => {
    jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick'] });
    const oldFetch = global.fetch;
    const writes: Array<{ path: string; predecessor?: string }> = [];
    let commentId = '';
    const pendingStatuses: Array<(value: Response) => void> = [];
    let commentReleased = false;
    const failedComment = () =>
      response({
        state: 'failed',
        statusCode: 422,
        error: 'comment rejected',
        result: { error: 'comment rejected', commentPosted: false },
      });
    const response = (body: unknown, status = 200) =>
      ({
        ok: status >= 200 && status < 300,
        status,
        text: async () => JSON.stringify(body),
        json: async () => body,
      }) as Response;
    global.fetch = jest.fn((url: string, init?: RequestInit) => {
      if (url === '/api/comment') {
        commentId = String(JSON.parse(String(init?.body)).actionId);
        writes.push({ path: url });
        return Promise.resolve(
          response({ ok: true, state: 'in_progress', actionId: commentId }),
        );
      }
      if (url === '/api/actionstatus') {
        if (commentReleased) return Promise.resolve(failedComment());
        return new Promise<Response>((resolve) => {
          pendingStatuses.push(resolve);
        });
      }
      if (url === '/api/triage') {
        writes.push({
          path: url,
          predecessor: (init?.headers as Record<string, string>)?.[
            'x-console-predecessor-action-id'
          ],
        });
        return Promise.resolve(
          response({ error: 'Predecessor operation failed' }, 409),
        );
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
        await jest.advanceTimersByTimeAsync(5200);
      });
      await act(async () => {
        commentReleased = true;
        for (const resolve of pendingStatuses) resolve(failedComment());
        await jest.advanceTimersByTimeAsync(6000);
      });
      expect(view.getByPlaceholderText('Leave a comment…')).toHaveValue('');
      expect(view.container).toHaveTextContent('2 not sent');
      expect(
        (await readDurableSubmits())
          .map(({ apiPath, failedReason, composerDraftBody }) => ({
            apiPath,
            failedReason,
            composerDraftBody,
          }))
          .sort((a, b) => String(a.apiPath).localeCompare(String(b.apiPath))),
      ).toEqual([
        {
          apiPath: '/api/comment',
          failedReason: 'comment rejected.',
          composerDraftBody: 'Keep this draft',
        },
        {
          apiPath: '/api/triage',
          failedReason: 'comment rejected.',
          composerDraftBody: undefined,
        },
      ]);
      const fetchMock = global.fetch as jest.Mock;
      const triageResponses = await Promise.all(
        fetchMock.mock.calls.flatMap(([url], index) =>
          url === '/api/triage'
            ? [fetchMock.mock.results[index].value as Promise<Response>]
            : [],
        ),
      );
      expect(
        await Promise.all(
          triageResponses.map(async (result) => ({
            status: result.status,
            body: await result.json(),
          })),
        ),
      ).toEqual(
        expect.not.arrayContaining([
          expect.not.objectContaining({
            status: 409,
            body: { error: 'Predecessor operation failed' },
          }),
        ]),
      );
    } finally {
      view.unmount();
      global.fetch = oldFetch;
      jest.useRealTimers();
    }
  });

  it('sends the later write after the earlier write is accepted, before it completes', async () => {
    jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick'] });
    const oldFetch = global.fetch;
    const writes: string[] = [];
    let commentId = '';
    let acceptedAt = 0;
    let laterSentAt = 0;
    global.fetch = jest.fn((url: string, init?: RequestInit) => {
      if (url === '/api/comment') {
        commentId = String(JSON.parse(String(init?.body)).actionId);
        acceptedAt = Date.now();
        writes.push(url);
        const body = { ok: true, state: 'in_progress', actionId: commentId };
        return Promise.resolve({
          ok: true,
          status: 200,
          text: async () => JSON.stringify(body),
          json: async () => body,
        } as Response);
      }
      if (url === '/api/actionstatus') return new Promise<Response>(() => {});
      if (url === '/api/triage') {
        laterSentAt = Date.now();
        writes.push(url);
        const body = {
          ok: true,
          state: 'in_progress',
          actionId: JSON.parse(String(init?.body)).actionId,
        };
        return Promise.resolve({
          ok: true,
          status: 200,
          text: async () => JSON.stringify(body),
          json: async () => body,
        } as Response);
      }
      return Promise.resolve({
        ok: true,
        status: 200,
        text: async () => '{}',
        json: async () => ({}),
      } as Response);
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
        await jest.advanceTimersByTimeAsync(5200);
      });
      expect(writes).toEqual(['/api/comment', '/api/triage']);
      expect(laterSentAt - acceptedAt).toBeLessThanOrEqual(200);
    } finally {
      view.unmount();
      global.fetch = oldFetch;
      jest.useRealTimers();
    }
  });

  it.each([
    { name: 'Confirmed & Close', first: '/api/comment' },
    { name: 'Reactivation Trigger', first: '/api/setdependedissueurl' },
  ])('C3 first write refused for $name', async ({ name, first }) => {
    jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick'] });
    const oldFetch = global.fetch;
    const writes: string[] = [];
    global.fetch = jest.fn((url: string) => {
      if (url === first || url === '/api/triage') writes.push(url);
      const body =
        url === first
          ? { error: 'first step refused', commentPosted: false }
          : { ok: true };
      return Promise.resolve({
        ok: url !== first,
        status: url === first ? 422 : 200,
        text: async () => JSON.stringify(body),
        json: async () => body,
      } as Response);
    }) as unknown as typeof fetch;
    const view = render(<Harness />);
    try {
      if (name === 'Confirmed & Close') fireEvent.click(view.getByText(name));
      else {
        fireEvent.click(view.getByRole('button', { name }));
        const dialog = view.getByRole('dialog', { name });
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
        await jest.advanceTimersByTimeAsync(6000);
      });
      expect(view.container).toHaveTextContent('2 not sent');
      expect(writes).toEqual([first]);
    } finally {
      view.unmount();
      global.fetch = oldFetch;
      jest.useRealTimers();
    }
  });
});
