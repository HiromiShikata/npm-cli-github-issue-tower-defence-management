import { act, renderHook } from '@testing-library/react';
import { fetchConsoleUnwrittenOperations } from '../lib/consoleApi';
import { useConsoleUnwrittenOperations } from './useConsoleUnwrittenOperations';

jest.mock('../lib/consoleApi', () => ({
  fetchConsoleUnwrittenOperations: jest.fn(),
}));

describe('useConsoleUnwrittenOperations', () => {
  it('polls every five seconds and keeps the previous list after a failed poll', async () => {
    const fetchMock = jest.mocked(fetchConsoleUnwrittenOperations);
    fetchMock
      .mockResolvedValueOnce([
        {
          id: 'operation-1',
          issueUrl: null,
          acceptedAt: '2026-12-29T00:00:00.000Z',
          failed: true,
        },
      ])
      .mockRejectedValueOnce(new Error('temporary failure'));
    jest.useFakeTimers();

    const { result } = renderHook(() => useConsoleUnwrittenOperations());
    expect(fetchMock).not.toHaveBeenCalled();
    expect(result.current).toEqual([]);
    await act(async () => {
      jest.advanceTimersByTime(5000);
      await Promise.resolve();
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(result.current).toEqual([
      {
        id: 'operation-1',
        issueUrl: null,
        acceptedAt: '2026-12-29T00:00:00.000Z',
        failed: true,
      },
    ]);

    await act(async () => {
      jest.advanceTimersByTime(5000);
      await Promise.resolve();
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(result.current).toEqual([
      {
        id: 'operation-1',
        issueUrl: null,
        acceptedAt: '2026-12-29T00:00:00.000Z',
        failed: true,
      },
    ]);
    jest.useRealTimers();
  });
});
