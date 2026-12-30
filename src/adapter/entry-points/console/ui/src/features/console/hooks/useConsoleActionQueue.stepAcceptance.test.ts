import { setImmediate as realSetImmediate } from 'node:timers';
import { act, renderHook } from '@testing-library/react';
import { postConsoleOperation } from '../lib/consoleApi';
import { durableSubmitQueueStore } from '../lib/durableSubmitQueueStore';
import { ACTION_TOAST_DELAY_MS } from '../logic/actionToast';
import {
  setPersistedConsoleActionsForStory,
  whenPersistedWritesSettled,
} from './consoleActionDelivery';
import type {
  ConsoleOfflineQueuedAction,
  ConsoleQueuedAction,
} from './useConsoleActionQueue';
import {
  consoleActionStepsRun,
  useConsoleActionQueue,
} from './useConsoleActionQueue';

const firstActionId = 'comment-action';
const secondActionId = 'close-action';
const issueUrl = 'https://github.com/acme/repository/issues/1';

const jsonResponse = (status: number, body: unknown) => ({
  ok: status >= 200 && status < 300,
  status,
  text: async () => JSON.stringify(body),
  json: async () => body,
});

const settlePersistence = async (): Promise<void> => {
  for (let round = 0; round < 10; round += 1) {
    await whenPersistedWritesSettled();
    await new Promise<void>((resolve) => realSetImmediate(resolve));
  }
};

const settle = async (): Promise<void> => {
  await act(async () => {
    for (let tick = 0; tick < 10; tick += 1) {
      await Promise.resolve().then(settlePersistence);
    }
  });
};

const offlineAction = (
  actionId: string,
  apiPath: string,
  requestBody: Record<string, unknown>,
): ConsoleOfflineQueuedAction => ({
  id: actionId,
  actionId,
  message: actionId,
  color: 'blue',
  enqueuedAt: 1,
  itemUrl: issueUrl,
  projectItemId: 'item-1',
  itemNumber: 1,
  repo: 'acme/repository',
  nameWithOwner: 'acme/repository',
  isPr: false,
  apiPath,
  requestBody,
});

describe('console action step acceptance', () => {
  let originalFetch: typeof fetch;

  beforeEach(() => {
    jest.useFakeTimers();
    originalFetch = global.fetch;
    localStorage.clear();
    setPersistedConsoleActionsForStory([]);
  });

  afterEach(() => {
    global.fetch = originalFetch;
    localStorage.clear();
    jest.useRealTimers();
  });

  it('persists the previous action id on every step after the first', async () => {
    const { result, unmount } = renderHook(() => useConsoleActionQueue());
    const action: ConsoleQueuedAction = {
      message: 'comment and close',
      color: 'blue',
      commit: async () => undefined,
      advance: () => undefined,
      offline: [
        offlineAction(firstActionId, '/api/comment', {
          pjcode: 'acme',
          url: issueUrl,
          body: 'confirmed',
          actionId: firstActionId,
        }),
        offlineAction(secondActionId, '/api/triage', {
          pjcode: 'acme',
          action: 'close',
          issueUrl,
          projectItemId: 'item-1',
          actionId: secondActionId,
        }),
      ],
    };

    act(() => result.current.enqueue(action));
    await settle();

    const storedActions = await durableSubmitQueueStore.listActions();
    expect(
      storedActions.map((entry) => entry.requestBody.afterActionId),
    ).toEqual([undefined, firstActionId]);
    unmount();
  });

  it('allows the next operation request while the previous acceptance remains in progress', async () => {
    const requests: Array<{ path: string; body: Record<string, unknown> }> = [];
    const actionStatusStates: string[] = [];
    let triageSeen = false;
    global.fetch = jest.fn((path: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      requests.push({ path, body });
      if (path === '/api/comment') {
        return Promise.resolve(
          jsonResponse(200, {
            ok: true,
            state: 'in_progress',
            actionId: firstActionId,
          }),
        );
      }
      if (path === '/api/actionstatus') {
        actionStatusStates.push(triageSeen ? 'completed' : 'in_progress');
        return Promise.resolve(
          jsonResponse(200, {
            ok: true,
            state: triageSeen ? 'completed' : 'in_progress',
            statusCode: 200,
            result: { ok: true },
          }),
        );
      }
      if (path === '/api/triage') {
        triageSeen = true;
        return Promise.resolve(jsonResponse(200, { ok: true }));
      }
      return Promise.reject(new Error(`unexpected request to ${path}`));
    }) as unknown as typeof fetch;

    const { result, unmount } = renderHook(() => useConsoleActionQueue());
    act(() =>
      result.current.enqueue({
        message: 'comment and close',
        color: 'blue',
        commit: (sentStepCount) =>
          consoleActionStepsRun(
            [
              () =>
                postConsoleOperation('/api/comment', {
                  pjcode: 'acme',
                  url: issueUrl,
                  body: 'confirmed',
                  actionId: firstActionId,
                }).then(() => undefined),
              () =>
                postConsoleOperation('/api/triage', {
                  pjcode: 'acme',
                  action: 'close',
                  issueUrl,
                  projectItemId: 'item-1',
                  actionId: secondActionId,
                }).then(() => undefined),
            ],
            sentStepCount,
          ),
        advance: () => undefined,
        offline: [
          offlineAction(firstActionId, '/api/comment', {
            pjcode: 'acme',
            url: issueUrl,
            body: 'confirmed',
            actionId: firstActionId,
          }),
          offlineAction(secondActionId, '/api/triage', {
            pjcode: 'acme',
            action: 'close',
            issueUrl,
            projectItemId: 'item-1',
            actionId: secondActionId,
          }),
        ],
      }),
    );
    await settle();
    await act(async () => {
      jest.advanceTimersByTime(ACTION_TOAST_DELAY_MS);
    });
    await settle();

    expect(requests.map((request) => request.path)).toContain('/api/triage');
    expect(actionStatusStates).toContain('in_progress');
    expect(
      requests.findIndex((request) => request.path === '/api/actionstatus'),
    ).toBeLessThan(
      requests.findIndex((request) => request.path === '/api/triage'),
    );
    const triageRequest = requests.find(
      (request) => request.path === '/api/triage',
    );
    expect(triageRequest?.body.afterActionId).toBe(firstActionId);
    triageSeen = true;
    await settle();
    unmount();
  });

  it('reports a failed first step and retries it before the dependent step', async () => {
    const requests: Array<{ path: string; body: Record<string, unknown> }> = [];
    let commentAttempts = 0;
    global.fetch = jest.fn((path: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      requests.push({ path, body });
      if (path === '/api/comment') {
        commentAttempts += 1;
        return commentAttempts === 1
          ? Promise.resolve(
              jsonResponse(500, { ok: false, error: 'comment failed' }),
            )
          : Promise.resolve(
              jsonResponse(200, {
                ok: true,
                state: 'in_progress',
                actionId: firstActionId,
              }),
            );
      }
      if (path === '/api/actionstatus') {
        return Promise.resolve(
          jsonResponse(200, {
            ok: true,
            state: 'completed',
            statusCode: 200,
            result: { ok: true },
          }),
        );
      }
      if (path === '/api/triage')
        return Promise.resolve(jsonResponse(200, { ok: true }));
      return Promise.reject(new Error(`unexpected request to ${path}`));
    }) as unknown as typeof fetch;

    const { result, unmount } = renderHook(() => useConsoleActionQueue());
    const action: ConsoleQueuedAction = {
      message: 'comment and close',
      color: 'blue',
      commit: (sentStepCount) =>
        consoleActionStepsRun(
          [
            () =>
              postConsoleOperation('/api/comment', {
                pjcode: 'acme',
                url: issueUrl,
                body: 'confirmed',
                actionId: firstActionId,
              }).then(() => undefined),
            () =>
              postConsoleOperation('/api/triage', {
                pjcode: 'acme',
                action: 'close',
                issueUrl,
                projectItemId: 'item-1',
                actionId: secondActionId,
              }).then(() => undefined),
          ],
          sentStepCount,
        ),
      advance: () => undefined,
      offline: [
        offlineAction(firstActionId, '/api/comment', {
          pjcode: 'acme',
          url: issueUrl,
          body: 'confirmed',
          actionId: firstActionId,
        }),
        offlineAction(secondActionId, '/api/triage', {
          pjcode: 'acme',
          action: 'close',
          issueUrl,
          projectItemId: 'item-1',
          actionId: secondActionId,
        }),
      ],
    };

    act(() => result.current.enqueue(action));
    await settle();
    await act(async () => {
      jest.advanceTimersByTime(ACTION_TOAST_DELAY_MS);
    });
    await settle();

    expect(result.current.error).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          message: action.message,
          reason: 'comment failed',
        }),
      ]),
    );
    const retry = result.current.error.find(
      (error) => error.message === action.message,
    )?.retry;
    expect(retry).toEqual(expect.any(Function));
    act(() => retry?.());
    await settle();

    expect(requests.map((request) => request.path)).toEqual([
      '/api/comment',
      '/api/comment',
      '/api/actionstatus',
      '/api/triage',
    ]);
    unmount();
  });
});
