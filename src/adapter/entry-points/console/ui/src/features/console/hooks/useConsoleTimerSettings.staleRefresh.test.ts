import { act, renderHook } from '@testing-library/react';
import {
  fetchConsoleTimerSettings,
  saveConsoleTimerSettings,
} from '../lib/consoleApi';
import { useConsoleTimerSettings } from './useConsoleTimerSettings';

jest.mock('../lib/consoleApi', () => ({
  fetchConsoleTimerSettings: jest.fn(),
  saveConsoleTimerSettings: jest.fn(),
}));

describe('useConsoleTimerSettings stale refresh result', () => {
  it('does not apply a fetch that began before a local save', async () => {
    let resolveFetch!: (value: {
      timerMode: boolean;
      projectMinutes: Record<string, number>;
    }) => void;
    jest.mocked(fetchConsoleTimerSettings).mockReturnValue(
      new Promise((resolve) => {
        resolveFetch = resolve;
      }),
    );
    jest.mocked(saveConsoleTimerSettings).mockResolvedValue({
      timerMode: true,
      projectMinutes: { alpha: 100 },
    });
    const { result } = renderHook(() => useConsoleTimerSettings());
    act(() => {
      result.current.openSettings();
      result.current.toggleDraftTimerMode(true);
      result.current.changeDraftMinutes('alpha', 100);
      result.current.saveSettings();
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    resolveFetch({ timerMode: false, projectMinutes: { alpha: 1 } });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(result.current.projectMinutes).toEqual({ alpha: 100 });
    expect(result.current.timerMode).toBe(true);
  });
});
