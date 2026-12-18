import { act, cleanup, renderHook } from '@testing-library/react';
import {
  fetchConsoleTimerSettings,
  saveConsoleTimerSettings,
} from '../lib/consoleApi';
import { TIMER_SETTINGS_KEY } from '../logic/timerSettings';
import { useConsoleTimerSettings } from './useConsoleTimerSettings';

jest.mock('../lib/consoleApi', () => ({
  fetchConsoleTimerSettings: jest.fn(),
  saveConsoleTimerSettings: jest.fn(),
}));

describe('useConsoleTimerSettings unchanged refresh', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    localStorage.clear();
    localStorage.setItem(
      TIMER_SETTINGS_KEY,
      JSON.stringify({ timerMode: false, projectMinutes: {} }),
    );
    localStorage.setItem('tdpm-timer-settings-server-migration-complete', '1');
    jest.clearAllMocks();
    jest
      .mocked(fetchConsoleTimerSettings)
      .mockResolvedValueOnce({ timerMode: true, projectMinutes: { acme: 30 } })
      .mockResolvedValue({ timerMode: true, projectMinutes: { acme: 30 } });
    jest
      .mocked(saveConsoleTimerSettings)
      .mockImplementation(async (settings) => settings);
  });

  afterEach(() => {
    cleanup();
    jest.useRealTimers();
  });

  it('keeps saved project minutes identity when the 15-second refresh is deep-equal', async () => {
    const { result } = renderHook(() => useConsoleTimerSettings());
    await act(async () => {
      await Promise.resolve();
    });
    const projectMinutesBeforeRefresh = result.current.projectMinutes;

    await act(async () => {
      await jest.advanceTimersByTimeAsync(15_000);
    });

    expect(
      Object.is(result.current.projectMinutes, projectMinutesBeforeRefresh),
    ).toBe(true);
  });
});
