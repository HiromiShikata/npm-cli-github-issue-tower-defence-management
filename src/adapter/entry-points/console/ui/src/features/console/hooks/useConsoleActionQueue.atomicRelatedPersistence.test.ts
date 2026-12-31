import { setImmediate as realSetImmediate } from 'node:timers';
import { act, renderHook } from '@testing-library/react';
import {
  ConsoleOperationRejectedError,
  ConsoleOperationTimeoutError,
} from '../lib/consoleApi';
import { durableSubmitQueueStore } from '../lib/durableSubmitQueueStore';
import { ACTION_TOAST_DELAY_MS } from '../logic/actionToast';
import { whenPersistedWritesSettled } from './consoleActionDelivery';
import {
  type ConsoleOfflinePayload,
  useConsoleActionQueue,
} from './useConsoleActionQueue';

describe('useConsoleActionQueue related persistence failure', () => {
  it('removes a successfully persisted sibling when another sibling cannot be saved', async () => {
    const putAction = jest
      .spyOn(durableSubmitQueueStore, 'putAction')
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('IndexedDB unavailable'));
    const removeAction = jest
      .spyOn(durableSubmitQueueStore, 'removeAction')
      .mockResolvedValue(undefined);
    const onPersistenceFailed = jest.fn();
    const { result } = renderHook(() => useConsoleActionQueue());
    const payload = (actionId: string): ConsoleOfflinePayload => ({
      id: actionId,
      itemUrl: 'https://github.com/example/repo/issues/1',
      projectItemId: 'item-1',
      itemNumber: 1,
      itemTitle: 'Item',
      repo: 'repo',
      nameWithOwner: 'example/repo',
      isPr: false,
      apiPath: '/api/comment',
      requestBody: { actionId },
    });
    const first = payload('related-comment');
    const second = { ...payload('related-close'), apiPath: '/api/triage' };
    try {
      act(() => {
        result.current.enqueue({
          message: 'Save comment and close',
          color: 'green',
          commit: jest.fn().mockResolvedValue(undefined),
          advance: jest.fn(),
          offline: [first, second],
          onPersistenceFailed,
        });
      });
      await act(async () => {
        await whenPersistedWritesSettled();
        await Promise.resolve();
      });
      expect(onPersistenceFailed).toHaveBeenCalled();
      expect(removeAction).toHaveBeenCalledWith(
        'related-comment',
        expect.objectContaining({
          actionId: 'related-comment',
          reason: 'unspecified',
        }),
      );
    } finally {
      putAction.mockRestore();
      removeAction.mockRestore();
    }
  });

  it.each([
    ['first request', 'related-comment'],
    ['second request', 'related-close'],
  ])(
    'sends both steps only through the direct route when the %s save fails',
    async (_failedRequest, failedActionId) => {
      const payload = (
        actionId: string,
        apiPath: string,
      ): ConsoleOfflinePayload => ({
        id: actionId,
        itemUrl: 'https://github.com/example/repo/issues/1',
        projectItemId: 'item-1',
        itemNumber: 1,
        itemTitle: 'Item',
        repo: 'repo',
        nameWithOwner: 'example/repo',
        isPr: false,
        apiPath,
        requestBody: { actionId },
      });
      const first = payload('related-comment', '/api/comment');
      const second = payload('related-close', '/api/triage');
      const realPutAction = durableSubmitQueueStore.putAction.bind(
        durableSubmitQueueStore,
      );
      const putAction = jest
        .spyOn(durableSubmitQueueStore, 'putAction')
        .mockImplementation(async (action) => {
          if (action.id === failedActionId) {
            throw new Error('IndexedDB unavailable');
          }
          await realPutAction(action);
        });
      const fetchMock = jest.fn(async () => ({
        ok: true,
        status: 200,
        json: async () => ({}),
      }));
      global.fetch = fetchMock as unknown as typeof fetch;
      const commit = jest.fn(async () => {});

      try {
        const { result } = renderHook(() => useConsoleActionQueue());
        act(() => {
          result.current.enqueue({
            message: 'Save comment and close',
            color: 'green',
            commit,
            advance: jest.fn(),
            offline: [first, second],
          });
        });
        await act(async () => {
          await whenPersistedWritesSettled();
          for (let tick = 0; tick < 10; tick += 1) {
            await Promise.resolve();
          }
          await new Promise<void>((resolve) => realSetImmediate(resolve));
        });
        await act(async () => {
          await whenPersistedWritesSettled();
          for (let tick = 0; tick < 10; tick += 1) {
            await Promise.resolve();
          }
        });

        expect(commit).toHaveBeenCalledTimes(1);
        expect(fetchMock).not.toHaveBeenCalledWith(
          first.apiPath,
          expect.anything(),
        );
        expect(fetchMock).not.toHaveBeenCalledWith(
          second.apiPath,
          expect.anything(),
        );
        expect(await durableSubmitQueueStore.listActions()).toEqual([]);

        jest.useFakeTimers();
        window.dispatchEvent(new Event('online'));
        jest.advanceTimersByTime(ACTION_TOAST_DELAY_MS + 1000);
        await act(async () => {
          await whenPersistedWritesSettled();
          await Promise.resolve();
        });
        expect(commit).toHaveBeenCalledTimes(1);
        expect(fetchMock).not.toHaveBeenCalled();
      } finally {
        putAction.mockRestore();
        jest.useRealTimers();
      }
    },
  );

  it.each([
    ['first request', 'related-comment', 'related-close'],
    ['second request', 'related-close', 'related-comment'],
  ])(
    'returns the stored %s to the persisted queue after a direct timeout',
    async (_failedRequest, failedActionId, storedActionId) => {
      const payload = (
        actionId: string,
        apiPath: string,
      ): ConsoleOfflinePayload => ({
        id: actionId,
        itemUrl: 'https://github.com/example/repo/issues/1',
        projectItemId: 'item-1',
        itemNumber: 1,
        itemTitle: 'Item',
        repo: 'repo',
        nameWithOwner: 'example/repo',
        isPr: false,
        apiPath,
        requestBody: { actionId },
      });
      const first = payload('related-comment', '/api/comment');
      const second = payload('related-close', '/api/triage');
      const storedAction = storedActionId === first.id ? first : second;
      const realPutAction = durableSubmitQueueStore.putAction.bind(
        durableSubmitQueueStore,
      );
      const putAction = jest
        .spyOn(durableSubmitQueueStore, 'putAction')
        .mockImplementation(async (action) => {
          if (action.id === failedActionId) {
            throw new Error('IndexedDB unavailable');
          }
          await realPutAction(action);
        });
      const fetchMock = jest.fn(async () => ({
        ok: true,
        status: 200,
        json: async () => ({}),
      }));
      global.fetch = fetchMock as unknown as typeof fetch;
      const commit = jest
        .fn()
        .mockRejectedValue(new ConsoleOperationTimeoutError());

      try {
        jest.useFakeTimers();
        const { result } = renderHook(() => useConsoleActionQueue());
        act(() => {
          result.current.enqueue({
            message: 'Save comment and close',
            color: 'green',
            commit,
            advance: jest.fn(),
            offline: [first, second],
          });
        });
        await act(async () => {
          await whenPersistedWritesSettled();
          for (let tick = 0; tick < 10; tick += 1) {
            await Promise.resolve();
          }
        });

        expect(commit).toHaveBeenCalledTimes(1);
        expect(fetchMock).not.toHaveBeenCalled();

        window.dispatchEvent(new Event('online'));
        jest.advanceTimersByTime(ACTION_TOAST_DELAY_MS + 1000);
        await act(async () => {
          await whenPersistedWritesSettled();
          for (let tick = 0; tick < 10; tick += 1) {
            await Promise.resolve();
          }
        });

        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(fetchMock).toHaveBeenCalledWith(
          storedAction.apiPath,
          expect.anything(),
        );
      } finally {
        for (const action of await durableSubmitQueueStore.listActions()) {
          await durableSubmitQueueStore.removeAction(action.id, {
            id: `test-${action.id}`,
            type: 'submit_removal_audit',
            actionId: action.id,
            reason: 'unspecified',
            at: new Date().toISOString(),
            pageLoadId: 'test',
            bundleVersion: 'test',
          });
        }
        putAction.mockRestore();
        jest.useRealTimers();
      }
    },
  );

  it('surfaces a direct-send failure after a related persistence failure', async () => {
    const first = {
      id: 'related-comment',
      itemUrl: 'https://github.com/example/repo/issues/1',
      projectItemId: 'item-1',
      itemNumber: 1,
      itemTitle: 'Item',
      repo: 'repo',
      nameWithOwner: 'example/repo',
      isPr: false,
      apiPath: '/api/comment',
      requestBody: { actionId: 'related-comment' },
    } satisfies ConsoleOfflinePayload;
    const second = {
      ...first,
      id: 'related-close',
      apiPath: '/api/triage',
      requestBody: { actionId: 'related-close' },
    } satisfies ConsoleOfflinePayload;
    const realPutAction = durableSubmitQueueStore.putAction.bind(
      durableSubmitQueueStore,
    );
    const putAction = jest
      .spyOn(durableSubmitQueueStore, 'putAction')
      .mockImplementation(async (action) => {
        if (action.id === first.id) {
          throw new Error('IndexedDB unavailable');
        }
        await realPutAction(action);
      });
    const commit = jest.fn(async () => {
      throw new Error('Direct delivery failed');
    });

    try {
      const { result } = renderHook(() => useConsoleActionQueue());
      act(() => {
        result.current.enqueue({
          message: 'Save comment and close',
          color: 'green',
          commit,
          advance: jest.fn(),
          offline: [first, second],
        });
      });
      await act(async () => {
        await whenPersistedWritesSettled();
        for (let tick = 0; tick < 10; tick += 1) {
          await Promise.resolve();
          await new Promise<void>((resolve) => realSetImmediate(resolve));
        }
      });

      expect(commit).toHaveBeenCalledTimes(1);
      expect(result.current.error).toEqual([
        expect.objectContaining({
          message: 'Save comment and close',
          reason: 'Direct delivery failed',
        }),
      ]);
    } finally {
      for (const action of await durableSubmitQueueStore.listActions()) {
        await durableSubmitQueueStore.removeAction(action.id, {
          id: `test-${action.id}`,
          type: 'submit_removal_audit',
          actionId: action.id,
          reason: 'unspecified',
          at: new Date().toISOString(),
          pageLoadId: 'test',
          bundleVersion: 'test',
        });
      }
      putAction.mockRestore();
    }
  });

  it.each([
    ['first request', 'related-comment', 'related-close'],
    ['second request', 'related-close', 'related-comment'],
  ])(
    'sends the stored %s after a composer-refused direct failure',
    async (_failedRequest, failedActionId, storedActionId) => {
      const payload = (
        actionId: string,
        apiPath: string,
      ): ConsoleOfflinePayload => ({
        id: actionId,
        itemUrl: 'https://github.com/example/repo/issues/1',
        projectItemId: 'item-1',
        itemNumber: 1,
        itemTitle: 'Item',
        repo: 'repo',
        nameWithOwner: 'example/repo',
        isPr: false,
        apiPath,
        requestBody: { actionId },
      });
      const first = payload('related-comment', '/api/comment');
      const second = payload('related-close', '/api/triage');
      const storedAction = storedActionId === first.id ? first : second;
      const realPutAction = durableSubmitQueueStore.putAction.bind(
        durableSubmitQueueStore,
      );
      const putAction = jest
        .spyOn(durableSubmitQueueStore, 'putAction')
        .mockImplementation(async (action) => {
          if (action.id === failedActionId) {
            throw new Error('IndexedDB unavailable');
          }
          await realPutAction(action);
        });
      const fetchMock = jest.fn(async () => ({
        ok: true,
        status: 200,
        json: async () => ({}),
      }));
      global.fetch = fetchMock as unknown as typeof fetch;
      const commit = jest
        .fn()
        .mockRejectedValue(
          new ConsoleOperationRejectedError('Rejected', false),
        );

      try {
        jest.useFakeTimers();
        const { result } = renderHook(() => useConsoleActionQueue());
        act(() => {
          result.current.enqueue({
            message: 'Save comment and close',
            color: 'green',
            commit,
            advance: jest.fn(),
            offline: [first, second],
            composerDraft: { projectItemId: 'item-1', body: 'Draft' },
          });
        });
        await act(async () => {
          await whenPersistedWritesSettled();
          for (let tick = 0; tick < 10; tick += 1) {
            await Promise.resolve();
            await new Promise<void>((resolve) => realSetImmediate(resolve));
          }
        });

        expect(commit).toHaveBeenCalledTimes(1);
        expect(result.current.error[0]).toEqual(
          expect.objectContaining({ retry: undefined }),
        );

        window.dispatchEvent(new Event('online'));
        jest.advanceTimersByTime(ACTION_TOAST_DELAY_MS + 1000);
        await act(async () => {
          await whenPersistedWritesSettled();
          for (let tick = 0; tick < 10; tick += 1) {
            await Promise.resolve();
          }
        });

        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(fetchMock).toHaveBeenCalledWith(
          storedAction.apiPath,
          expect.anything(),
        );
      } finally {
        for (const action of await durableSubmitQueueStore.listActions()) {
          await durableSubmitQueueStore.removeAction(action.id, {
            id: `test-${action.id}`,
            type: 'submit_removal_audit',
            actionId: action.id,
            reason: 'unspecified',
            at: new Date().toISOString(),
            pageLoadId: 'test',
            bundleVersion: 'test',
          });
        }
        putAction.mockRestore();
        jest.useRealTimers();
      }
    },
  );

  it.each([
    ['first request', 'related-comment', 'related-close'],
    ['second request', 'related-close', 'related-comment'],
  ])(
    'sends the stored %s after dismissing a direct-send failure',
    async (_failedRequest, failedActionId, storedActionId) => {
      const payload = (
        actionId: string,
        apiPath: string,
      ): ConsoleOfflinePayload => ({
        id: actionId,
        itemUrl: 'https://github.com/example/repo/issues/1',
        projectItemId: 'item-1',
        itemNumber: 1,
        itemTitle: 'Item',
        repo: 'repo',
        nameWithOwner: 'example/repo',
        isPr: false,
        apiPath,
        requestBody: { actionId },
      });
      const first = payload('related-comment', '/api/comment');
      const second = payload('related-close', '/api/triage');
      const storedAction = storedActionId === first.id ? first : second;
      const realPutAction = durableSubmitQueueStore.putAction.bind(
        durableSubmitQueueStore,
      );
      const putAction = jest
        .spyOn(durableSubmitQueueStore, 'putAction')
        .mockImplementation(async (action) => {
          if (action.id === failedActionId) {
            throw new Error('IndexedDB unavailable');
          }
          await realPutAction(action);
        });
      const fetchMock = jest.fn(async () => ({
        ok: true,
        status: 200,
        json: async () => ({}),
      }));
      global.fetch = fetchMock as unknown as typeof fetch;
      const commit = jest
        .fn()
        .mockRejectedValue(new Error('Direct delivery failed'));

      try {
        jest.useFakeTimers();
        const { result } = renderHook(() => useConsoleActionQueue());
        act(() => {
          result.current.enqueue({
            message: 'Save comment and close',
            color: 'green',
            commit,
            advance: jest.fn(),
            offline: [first, second],
          });
        });
        await act(async () => {
          await whenPersistedWritesSettled();
          for (let tick = 0; tick < 10; tick += 1) {
            await Promise.resolve();
            await new Promise<void>((resolve) => realSetImmediate(resolve));
          }
        });

        expect(commit).toHaveBeenCalledTimes(1);
        const errorId = result.current.error[0]?.id;
        expect(errorId).toBeDefined();

        act(() => {
          result.current.dismissError(errorId as string);
        });
        window.dispatchEvent(new Event('online'));
        await act(async () => {
          await whenPersistedWritesSettled();
          for (let tick = 0; tick < 10; tick += 1) {
            await Promise.resolve();
          }
        });

        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(fetchMock).toHaveBeenCalledWith(
          storedAction.apiPath,
          expect.anything(),
        );
      } finally {
        for (const action of await durableSubmitQueueStore.listActions()) {
          await durableSubmitQueueStore.removeAction(action.id, {
            id: `test-${action.id}`,
            type: 'submit_removal_audit',
            actionId: action.id,
            reason: 'unspecified',
            at: new Date().toISOString(),
            pageLoadId: 'test',
            bundleVersion: 'test',
          });
        }
        putAction.mockRestore();
        jest.useRealTimers();
      }
    },
  );

  it.each([
    ['first request', 'related-comment'],
    ['second request', 'related-close'],
  ])(
    'does not use the queue route when retrying after the %s save fails',
    async (_failedRequest, failedActionId) => {
      const payload = (
        actionId: string,
        apiPath: string,
      ): ConsoleOfflinePayload => ({
        id: actionId,
        itemUrl: 'https://github.com/example/repo/issues/1',
        projectItemId: 'item-1',
        itemNumber: 1,
        itemTitle: 'Item',
        repo: 'repo',
        nameWithOwner: 'example/repo',
        isPr: false,
        apiPath,
        requestBody: { actionId },
      });
      const first = payload('related-comment', '/api/comment');
      const second = payload('related-close', '/api/triage');
      const realPutAction = durableSubmitQueueStore.putAction.bind(
        durableSubmitQueueStore,
      );
      const putAction = jest
        .spyOn(durableSubmitQueueStore, 'putAction')
        .mockImplementation(async (action) => {
          if (action.id === failedActionId) {
            throw new Error('IndexedDB unavailable');
          }
          await realPutAction(action);
        });
      const fetchMock = jest.fn(async () => ({
        ok: true,
        status: 200,
        json: async () => ({}),
      }));
      global.fetch = fetchMock as unknown as typeof fetch;
      const commit = jest
        .fn(async () => {})
        .mockRejectedValueOnce(new Error('Direct delivery failed'))
        .mockResolvedValueOnce(undefined);

      try {
        const { result } = renderHook(() => useConsoleActionQueue());
        act(() => {
          result.current.enqueue({
            message: 'Save comment and close',
            color: 'green',
            commit,
            advance: jest.fn(),
            offline: [first, second],
          });
        });
        await act(async () => {
          await whenPersistedWritesSettled();
          for (let tick = 0; tick < 10; tick += 1) {
            await Promise.resolve();
            await new Promise<void>((resolve) => realSetImmediate(resolve));
          }
        });

        expect(commit).toHaveBeenCalledTimes(1);
        expect(result.current.error).toEqual([
          expect.objectContaining({
            message: 'Save comment and close',
            reason: 'Direct delivery failed',
            retry: expect.any(Function),
          }),
        ]);
        expect(fetchMock).not.toHaveBeenCalledWith(
          first.apiPath,
          expect.anything(),
        );
        expect(fetchMock).not.toHaveBeenCalledWith(
          second.apiPath,
          expect.anything(),
        );

        jest.useFakeTimers();
        window.dispatchEvent(new Event('online'));
        jest.advanceTimersByTime(ACTION_TOAST_DELAY_MS + 1000);
        await act(async () => {
          await whenPersistedWritesSettled();
          await Promise.resolve();
        });
        expect(result.current.error).toEqual([
          expect.objectContaining({
            message: 'Save comment and close',
            reason: 'Direct delivery failed',
            retry: expect.any(Function),
          }),
        ]);
        expect(commit).toHaveBeenCalledTimes(1);

        act(() => {
          result.current.error[0]?.retry?.();
        });
        await act(async () => {
          await Promise.resolve();
          await new Promise<void>((resolve) => realSetImmediate(resolve));
          await Promise.resolve();
        });

        expect(commit).toHaveBeenCalledTimes(2);
        expect(fetchMock).not.toHaveBeenCalledWith(
          first.apiPath,
          expect.anything(),
        );
        expect(fetchMock).not.toHaveBeenCalledWith(
          second.apiPath,
          expect.anything(),
        );
        expect(await durableSubmitQueueStore.listActions()).toEqual([]);
      } finally {
        for (const action of await durableSubmitQueueStore.listActions()) {
          await durableSubmitQueueStore.removeAction(action.id, {
            id: `test-${action.id}`,
            type: 'submit_removal_audit',
            actionId: action.id,
            reason: 'unspecified',
            at: new Date().toISOString(),
            pageLoadId: 'test',
            bundleVersion: 'test',
          });
        }
        putAction.mockRestore();
        jest.useRealTimers();
      }
    },
  );
});
