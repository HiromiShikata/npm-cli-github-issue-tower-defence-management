import { act, cleanup, renderHook } from '@testing-library/react';
import { CONSOLE_LIST_READ_TIMEOUT_MS } from '../lib/consoleTimings';
import {
  CONSOLE_TAB_REFRESH_INTERVAL_MS,
  forgetInFlightConsoleListRequests,
  useConsoleTabData,
} from './useConsoleTabData';

const payload = {
  pjcode: 'acme',
  generatedAt: '2026-06-19T00:00:00.000Z',
  statusOptions: [],
  storyColors: {},
  items: [],
};

const flush = async (milliseconds: number): Promise<void> => {
  await act(async () => {
    await jest.advanceTimersByTimeAsync(milliseconds);
  });
};

describe('useConsoleTabData unchanged background reload', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    forgetInFlightConsoleListRequests();
    localStorage.clear();
    global.fetch = jest.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => payload,
    })) as unknown as typeof fetch;
  });

  afterEach(async () => {
    cleanup();
    await jest.advanceTimersByTimeAsync(CONSOLE_LIST_READ_TIMEOUT_MS);
    jest.useRealTimers();
  });

  it('keeps the visible snapshots object when the 60-second reload is identical', async () => {
    const { result } = renderHook(() => useConsoleTabData('acme'));
    await flush(0);
    const snapshotsBeforeReload = result.current.snapshots;

    await flush(CONSOLE_TAB_REFRESH_INTERVAL_MS);

    expect(Object.is(result.current.snapshots, snapshotsBeforeReload)).toBe(
      true,
    );
  });
});
