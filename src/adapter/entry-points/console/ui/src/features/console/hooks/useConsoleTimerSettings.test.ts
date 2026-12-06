import { act, renderHook } from '@testing-library/react';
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

describe('useConsoleTimerSettings', () => {
  beforeEach(() => {
    localStorage.clear();
    jest.clearAllMocks();
    jest.mocked(fetchConsoleTimerSettings).mockResolvedValue(null);
    jest
      .mocked(saveConsoleTimerSettings)
      .mockImplementation(async (settings) => settings);
  });

  it('initialises with timer mode off and empty project minutes when localStorage is empty', () => {
    const { result } = renderHook(() => useConsoleTimerSettings());
    expect(result.current.timerMode).toBe(false);
    expect(result.current.projectMinutes).toEqual({});
    expect(result.current.isOpen).toBe(false);
  });

  it('openSettings resets draft to the current saved settings, not the previous draft', () => {
    localStorage.setItem(
      TIMER_SETTINGS_KEY,
      JSON.stringify({ timerMode: true, projectMinutes: { acme: 30 } }),
    );
    const { result } = renderHook(() => useConsoleTimerSettings());
    act(() => {
      result.current.openSettings();
    });
    act(() => {
      result.current.changeDraftMinutes('acme', 99);
    });
    act(() => {
      result.current.closeSettings();
    });
    act(() => {
      result.current.openSettings();
    });
    expect(result.current.draftTimerMode).toBe(true);
    expect(result.current.draftProjectMinutes).toEqual({ acme: 30 });
  });

  it('openSettings sets isOpen to true', () => {
    const { result } = renderHook(() => useConsoleTimerSettings());
    act(() => {
      result.current.openSettings();
    });
    expect(result.current.isOpen).toBe(true);
  });

  it('changeDraftMinutes mutates draft but does not change saved or localStorage', () => {
    const { result } = renderHook(() => useConsoleTimerSettings());
    act(() => {
      result.current.openSettings();
    });
    act(() => {
      result.current.changeDraftMinutes('acme', 45);
    });
    expect(result.current.draftProjectMinutes).toEqual({ acme: 45 });
    expect(result.current.projectMinutes).toEqual({});
    expect(localStorage.getItem(TIMER_SETTINGS_KEY)).toBeNull();
  });

  it('saveSettings writes to localStorage with key tdpm-timer-settings and closes the dialog', () => {
    const { result } = renderHook(() => useConsoleTimerSettings());
    act(() => {
      result.current.openSettings();
    });
    act(() => {
      result.current.toggleDraftTimerMode(true);
    });
    act(() => {
      result.current.changeDraftMinutes('acme', 20);
    });
    act(() => {
      result.current.saveSettings();
    });
    expect(result.current.isOpen).toBe(false);
    const stored = localStorage.getItem(TIMER_SETTINGS_KEY);
    expect(stored).not.toBeNull();
    const parsed = JSON.parse(stored as string) as unknown;
    expect(parsed).toEqual({ timerMode: true, projectMinutes: { acme: 20 } });
    expect(result.current.timerMode).toBe(true);
    expect(result.current.projectMinutes).toEqual({ acme: 20 });
  });

  it('closeSettings discards draft without writing to localStorage', () => {
    const { result } = renderHook(() => useConsoleTimerSettings());
    act(() => {
      result.current.openSettings();
    });
    act(() => {
      result.current.changeDraftMinutes('acme', 60);
    });
    act(() => {
      result.current.closeSettings();
    });
    expect(result.current.isOpen).toBe(false);
    expect(localStorage.getItem(TIMER_SETTINGS_KEY)).toBeNull();
    expect(result.current.projectMinutes).toEqual({});
  });

  it('toggleDraftTimerMode updates draftTimerMode without affecting saved timerMode', () => {
    const { result } = renderHook(() => useConsoleTimerSettings());
    act(() => {
      result.current.openSettings();
    });
    act(() => {
      result.current.toggleDraftTimerMode(true);
    });
    expect(result.current.draftTimerMode).toBe(true);
    expect(result.current.timerMode).toBe(false);
  });

  it('keeps migration retryable when the server save fails', async () => {
    localStorage.setItem(
      TIMER_SETTINGS_KEY,
      JSON.stringify({ timerMode: true, projectMinutes: { acme: 20 } }),
    );
    const error = new Error('network down');
    jest.mocked(saveConsoleTimerSettings).mockRejectedValue(error);
    const consoleError = jest
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);

    try {
      const { unmount } = renderHook(() => useConsoleTimerSettings());
      await act(async () => {
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
      });
      expect(
        localStorage.getItem('tdpm-timer-settings-server-migration-complete'),
      ).toBeNull();
      expect(saveConsoleTimerSettings).toHaveBeenCalledWith({
        timerMode: true,
        projectMinutes: { acme: 20 },
      });
      expect(consoleError).toHaveBeenCalledWith(
        'Failed to migrate console timer settings:',
        error,
      );
      unmount();
    } finally {
      consoleError.mockRestore();
    }
  });

  it('retries migration and writes the marker only after a later server save succeeds', async () => {
    const localSettings = {
      timerMode: true,
      projectMinutes: { acme: 20 },
    };
    localStorage.setItem(TIMER_SETTINGS_KEY, JSON.stringify(localSettings));
    jest.useFakeTimers();
    const error = new Error('temporary failure');
    jest
      .mocked(saveConsoleTimerSettings)
      .mockRejectedValueOnce(error)
      .mockResolvedValueOnce(localSettings);
    const consoleError = jest
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);

    try {
      const { unmount } = renderHook(() => useConsoleTimerSettings());
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(
        localStorage.getItem('tdpm-timer-settings-server-migration-complete'),
      ).toBeNull();

      await act(async () => {
        await jest.advanceTimersByTimeAsync(15_000);
      });

      expect(saveConsoleTimerSettings).toHaveBeenCalledTimes(2);
      expect(
        localStorage.getItem('tdpm-timer-settings-server-migration-complete'),
      ).toBe('1');
      expect(consoleError).toHaveBeenCalledWith(
        'Failed to migrate console timer settings:',
        error,
      );
      unmount();
    } finally {
      consoleError.mockRestore();
      jest.useRealTimers();
    }
  });

  it('exposes a visible error when saving settings fails', async () => {
    const error = new Error('server unavailable');
    jest.mocked(saveConsoleTimerSettings).mockRejectedValue(error);
    const { result } = renderHook(() => useConsoleTimerSettings());

    act(() => {
      result.current.openSettings();
      result.current.saveSettings();
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(
      (result.current as typeof result.current & { error: string | null })
        .error,
    ).toBe('server unavailable');
  });

  it('synchronizes a saved draft with the server response', async () => {
    const serverSettings = {
      timerMode: false,
      projectMinutes: { acme: 0 },
    };
    localStorage.setItem('tdpm-timer-settings-server-migration-complete', '1');
    jest.mocked(fetchConsoleTimerSettings).mockResolvedValue(null);
    jest.mocked(saveConsoleTimerSettings).mockResolvedValue(serverSettings);
    const { result } = renderHook(() => useConsoleTimerSettings());

    act(() => {
      result.current.openSettings();
      result.current.toggleDraftTimerMode(true);
      result.current.changeDraftMinutes('acme', 20);
      result.current.saveSettings();
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(saveConsoleTimerSettings).toHaveBeenCalledWith({
      timerMode: true,
      projectMinutes: { acme: 20 },
    });
    expect(result.current.timerMode).toBe(false);
    expect(result.current.projectMinutes).toEqual({ acme: 0 });
  });

  it('keeps server refreshes blocked until every overlapping local save settles', async () => {
    const firstSave = { timerMode: true, projectMinutes: { acme: 10 } };
    const secondSave = { timerMode: false, projectMinutes: { acme: 20 } };
    const refreshResult = { timerMode: true, projectMinutes: { acme: 999 } };
    let resolveFirst: (value: typeof firstSave) => void = () => undefined;
    let resolveSecond: (value: typeof secondSave) => void = () => undefined;
    const firstPending = new Promise<typeof firstSave>((resolve) => {
      resolveFirst = resolve;
    });
    const secondPending = new Promise<typeof secondSave>((resolve) => {
      resolveSecond = resolve;
    });
    localStorage.setItem('tdpm-timer-settings-server-migration-complete', '1');
    jest.useFakeTimers();
    jest.mocked(fetchConsoleTimerSettings).mockResolvedValue(refreshResult);
    jest
      .mocked(saveConsoleTimerSettings)
      .mockReturnValueOnce(firstPending)
      .mockReturnValueOnce(secondPending);
    try {
      const { result } = renderHook(() => useConsoleTimerSettings());
      await act(async () => {
        await Promise.resolve();
      });

      act(() => {
        result.current.openSettings();
        result.current.toggleDraftTimerMode(firstSave.timerMode);
        result.current.changeDraftMinutes('acme', 10);
        result.current.saveSettings();
        result.current.openSettings();
        result.current.toggleDraftTimerMode(secondSave.timerMode);
        result.current.changeDraftMinutes('acme', 20);
        result.current.saveSettings();
      });

      await act(async () => {
        resolveFirst(firstSave);
        await firstPending;
        await Promise.resolve();
      });
      await act(async () => {
        await jest.advanceTimersByTimeAsync(15_000);
      });
      expect(result.current.projectMinutes).toEqual({ acme: 20 });

      await act(async () => {
        resolveSecond(secondSave);
        await secondPending;
      });
      expect(result.current.projectMinutes).toEqual({ acme: 20 });
      expect(result.current.timerMode).toBe(false);
    } finally {
      jest.useRealTimers();
    }
  });

  it('keeps a failed local save authoritative and retries it on the next refresh', async () => {
    const oldSettings = { timerMode: false, projectMinutes: { acme: 0 } };
    const newSettings = { timerMode: true, projectMinutes: { acme: 20 } };
    localStorage.setItem('tdpm-timer-settings-server-migration-complete', '1');
    jest.mocked(fetchConsoleTimerSettings).mockResolvedValue(oldSettings);
    jest
      .mocked(saveConsoleTimerSettings)
      .mockRejectedValue(new Error('server unavailable'));
    jest.useFakeTimers();
    try {
      const { result } = renderHook(() => useConsoleTimerSettings());
      await act(async () => {
        await Promise.resolve();
      });
      act(() => {
        result.current.openSettings();
        result.current.toggleDraftTimerMode(newSettings.timerMode);
        result.current.changeDraftMinutes('acme', 20);
        result.current.saveSettings();
      });
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });

      jest.mocked(saveConsoleTimerSettings).mockResolvedValue(newSettings);
      await act(async () => {
        await jest.advanceTimersByTimeAsync(15_000);
      });

      expect(result.current.timerMode).toBe(true);
      expect(result.current.projectMinutes).toEqual({ acme: 20 });
      expect(saveConsoleTimerSettings).toHaveBeenCalledWith(newSettings);
    } finally {
      jest.useRealTimers();
    }
  });

  it('does not retry stale failed settings after a later save succeeds', async () => {
    const settingsA = { timerMode: true, projectMinutes: { acme: 10 } };
    const settingsB = { timerMode: false, projectMinutes: { acme: 20 } };
    localStorage.setItem('tdpm-timer-settings-server-migration-complete', '1');
    jest.useFakeTimers();
    jest
      .mocked(saveConsoleTimerSettings)
      .mockRejectedValueOnce(new Error('temporary'))
      .mockResolvedValueOnce(settingsB);
    try {
      const { result } = renderHook(() => useConsoleTimerSettings());
      act(() => {
        result.current.openSettings();
        result.current.toggleDraftTimerMode(settingsA.timerMode);
        result.current.changeDraftMinutes('acme', 10);
        result.current.saveSettings();
      });
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });
      act(() => {
        result.current.openSettings();
        result.current.toggleDraftTimerMode(settingsB.timerMode);
        result.current.changeDraftMinutes('acme', 20);
        result.current.saveSettings();
      });
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });
      jest.mocked(saveConsoleTimerSettings).mockClear();
      await act(async () => {
        await jest.advanceTimersByTimeAsync(15_000);
      });
      expect(saveConsoleTimerSettings).not.toHaveBeenCalledWith(settingsA);
    } finally {
      jest.useRealTimers();
    }
  });

  it('does not let an older pending refresh overwrite a newer local save', async () => {
    const settingsA = { timerMode: true, projectMinutes: { acme: 10 } };
    const settingsB = { timerMode: false, projectMinutes: { acme: 20 } };
    let resolveRefresh!: (value: typeof settingsA) => void;
    const refreshPending = new Promise<typeof settingsA>((resolve) => {
      resolveRefresh = resolve;
    });
    localStorage.setItem('tdpm-timer-settings-server-migration-complete', '1');
    jest.useFakeTimers();
    jest
      .mocked(saveConsoleTimerSettings)
      .mockRejectedValueOnce(new Error('initial save failed'))
      .mockReturnValueOnce(refreshPending)
      .mockResolvedValueOnce(settingsB);
    try {
      const { result } = renderHook(() => useConsoleTimerSettings());
      act(() => {
        result.current.openSettings();
        result.current.toggleDraftTimerMode(settingsA.timerMode);
        result.current.changeDraftMinutes('acme', 10);
        result.current.saveSettings();
      });
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });

      await act(async () => {
        await jest.advanceTimersByTimeAsync(15_000);
      });
      act(() => {
        result.current.openSettings();
        result.current.toggleDraftTimerMode(settingsB.timerMode);
        result.current.changeDraftMinutes('acme', 20);
        result.current.saveSettings();
      });
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });
      resolveRefresh(settingsA);
      await act(async () => {
        await refreshPending;
        await Promise.resolve();
      });

      expect(result.current.timerMode).toBe(false);
      expect(result.current.projectMinutes).toEqual({ acme: 20 });
      expect(saveConsoleTimerSettings).toHaveBeenCalledWith(settingsB);
    } finally {
      jest.useRealTimers();
    }
  });

  describe('refresh while a newer local save is in flight', () => {
    const settingsA = { timerMode: true, projectMinutes: { acme: 10 } };
    const settingsB = { timerMode: false, projectMinutes: { acme: 20 } };

    const saveFrom = (
      result: { current: ReturnType<typeof useConsoleTimerSettings> },
      settings: typeof settingsA,
      minutes: number,
    ): void => {
      act(() => {
        result.current.openSettings();
        result.current.toggleDraftTimerMode(settings.timerMode);
        result.current.changeDraftMinutes('acme', minutes);
        result.current.saveSettings();
      });
    };

    const countCallsWith = (settings: typeof settingsA): number =>
      jest
        .mocked(saveConsoleTimerSettings)
        .mock.calls.filter(
          ([called]) => JSON.stringify(called) === JSON.stringify(settings),
        ).length;

    it('does not re-post an older pending value while a newer save is in flight and never re-posts it afterwards', async () => {
      let resolveB: (value: typeof settingsB) => void = () => undefined;
      const savePendingB = new Promise<typeof settingsB>((resolve) => {
        resolveB = resolve;
      });
      localStorage.setItem(
        'tdpm-timer-settings-server-migration-complete',
        '1',
      );
      jest.useFakeTimers();
      jest
        .mocked(saveConsoleTimerSettings)
        .mockRejectedValueOnce(new Error('save A failed'))
        .mockReturnValueOnce(savePendingB);
      try {
        const { result } = renderHook(() => useConsoleTimerSettings());
        await act(async () => {
          await Promise.resolve();
        });
        saveFrom(result, settingsA, 10);
        await act(async () => {
          await Promise.resolve();
          await Promise.resolve();
        });
        saveFrom(result, settingsB, 20);

        await act(async () => {
          await jest.advanceTimersByTimeAsync(15_000);
        });
        expect(countCallsWith(settingsA)).toBe(1);

        await act(async () => {
          resolveB(settingsB);
          await savePendingB;
          await Promise.resolve();
        });
        expect(result.current.projectMinutes).toEqual({ acme: 20 });
        expect(result.current.timerMode).toBe(false);

        await act(async () => {
          await jest.advanceTimersByTimeAsync(15_000);
        });
        expect(countCallsWith(settingsA)).toBe(1);
        expect(countCallsWith(settingsB)).toBe(1);
      } finally {
        jest.useRealTimers();
      }
    });

    it('re-posts the newer value, not the older one, on the next refresh when the newer save fails', async () => {
      let rejectB: (reason: Error) => void = () => undefined;
      const savePendingB = new Promise<typeof settingsB>((_resolve, reject) => {
        rejectB = reject;
      });
      localStorage.setItem(
        'tdpm-timer-settings-server-migration-complete',
        '1',
      );
      jest.useFakeTimers();
      jest
        .mocked(saveConsoleTimerSettings)
        .mockRejectedValueOnce(new Error('save A failed'))
        .mockReturnValueOnce(savePendingB);
      try {
        const { result } = renderHook(() => useConsoleTimerSettings());
        await act(async () => {
          await Promise.resolve();
        });
        saveFrom(result, settingsA, 10);
        await act(async () => {
          await Promise.resolve();
          await Promise.resolve();
        });
        saveFrom(result, settingsB, 20);

        await act(async () => {
          rejectB(new Error('save B failed'));
          await savePendingB.catch(() => undefined);
          await Promise.resolve();
        });
        jest
          .mocked(saveConsoleTimerSettings)
          .mockImplementation(async (settings) => settings);
        await act(async () => {
          await jest.advanceTimersByTimeAsync(15_000);
        });

        expect(countCallsWith(settingsB)).toBe(2);
        expect(countCallsWith(settingsA)).toBe(1);
        expect(result.current.projectMinutes).toEqual({ acme: 20 });
      } finally {
        jest.useRealTimers();
      }
    });

    it('starts a newer save only after the in-flight pending re-post settles and posts the newer value last', async () => {
      let resolveRepostA: (value: typeof settingsA) => void = () => undefined;
      const repostPendingA = new Promise<typeof settingsA>((resolve) => {
        resolveRepostA = resolve;
      });
      let resolveB: (value: typeof settingsB) => void = () => undefined;
      const savePendingB = new Promise<typeof settingsB>((resolve) => {
        resolveB = resolve;
      });
      localStorage.setItem(
        'tdpm-timer-settings-server-migration-complete',
        '1',
      );
      jest.useFakeTimers();
      jest
        .mocked(saveConsoleTimerSettings)
        .mockRejectedValueOnce(new Error('save A failed'))
        .mockReturnValueOnce(repostPendingA)
        .mockReturnValueOnce(savePendingB);
      try {
        const { result } = renderHook(() => useConsoleTimerSettings());
        await act(async () => {
          await Promise.resolve();
        });
        saveFrom(result, settingsA, 10);
        await act(async () => {
          await Promise.resolve();
          await Promise.resolve();
        });

        await act(async () => {
          await jest.advanceTimersByTimeAsync(15_000);
        });
        expect(countCallsWith(settingsA)).toBe(2);

        saveFrom(result, settingsB, 20);
        await act(async () => {
          await Promise.resolve();
        });
        expect(countCallsWith(settingsB)).toBe(0);

        await act(async () => {
          resolveRepostA(settingsA);
          await repostPendingA;
          await Promise.resolve();
          await Promise.resolve();
        });
        expect(countCallsWith(settingsB)).toBe(1);

        await act(async () => {
          resolveB(settingsB);
          await savePendingB;
          await Promise.resolve();
        });

        const postedValues = jest
          .mocked(saveConsoleTimerSettings)
          .mock.calls.map(([called]) => called);
        expect(postedValues).toEqual([settingsA, settingsA, settingsB]);
        expect(result.current.projectMinutes).toEqual({ acme: 20 });
        expect(result.current.timerMode).toBe(false);
      } finally {
        jest.useRealTimers();
      }
    });

    it('posts only the newer value overall when a refresh tick happens while the newer save is in flight', async () => {
      let resolveB: (value: typeof settingsB) => void = () => undefined;
      const savePendingB = new Promise<typeof settingsB>((resolve) => {
        resolveB = resolve;
      });
      localStorage.setItem(
        'tdpm-timer-settings-server-migration-complete',
        '1',
      );
      jest.useFakeTimers();
      jest
        .mocked(saveConsoleTimerSettings)
        .mockRejectedValueOnce(new Error('save A failed'))
        .mockReturnValueOnce(savePendingB);
      try {
        const { result } = renderHook(() => useConsoleTimerSettings());
        await act(async () => {
          await Promise.resolve();
        });
        saveFrom(result, settingsA, 10);
        await act(async () => {
          await Promise.resolve();
          await Promise.resolve();
        });
        saveFrom(result, settingsB, 20);

        await act(async () => {
          await jest.advanceTimersByTimeAsync(15_000);
        });
        await act(async () => {
          resolveB(settingsB);
          await savePendingB;
          await Promise.resolve();
        });
        await act(async () => {
          await jest.advanceTimersByTimeAsync(30_000);
        });

        const postedValues = jest
          .mocked(saveConsoleTimerSettings)
          .mock.calls.map(([called]) => called);
        expect(postedValues).toEqual([settingsA, settingsB]);
        expect(result.current.projectMinutes).toEqual({ acme: 20 });
      } finally {
        jest.useRealTimers();
      }
    });
  });
});
