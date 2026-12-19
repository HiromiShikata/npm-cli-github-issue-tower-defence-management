import { act, renderHook } from '@testing-library/react';
import { durableSubmitQueueStore } from '../lib/durableSubmitQueueStore';
import { whenPersistedWritesSettled } from './consoleActionDelivery';
import { useConsoleActionQueue } from './useConsoleActionQueue';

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
    const first = {
      id: 'related-comment',
      apiPath: '/api/comment',
      requestBody: { actionId: 'related-comment' },
    };
    const second = {
      id: 'related-close',
      apiPath: '/api/triage',
      requestBody: { actionId: 'related-close' },
    };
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
      expect(removeAction).toHaveBeenCalledWith('related-comment');
    } finally {
      putAction.mockRestore();
      removeAction.mockRestore();
    }
  });
});
