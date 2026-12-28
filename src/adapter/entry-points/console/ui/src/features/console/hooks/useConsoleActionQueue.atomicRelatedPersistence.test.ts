import { act, renderHook } from '@testing-library/react';
import { durableSubmitQueueStore } from '../lib/durableSubmitQueueStore';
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
});
