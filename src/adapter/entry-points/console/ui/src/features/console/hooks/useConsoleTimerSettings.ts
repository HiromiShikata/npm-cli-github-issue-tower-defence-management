import { useCallback, useEffect, useRef, useState } from 'react';
import {
  fetchConsoleTimerSettings,
  saveConsoleTimerSettings,
} from '../lib/consoleApi';
import {
  readTimerSettings,
  TIMER_SETTINGS_KEY,
  type TimerSettings,
  writeTimerSettings,
} from '../logic/timerSettings';

export type ConsoleTimerSettingsState = {
  timerMode: boolean;
  projectMinutes: Record<string, number>;
  isOpen: boolean;
  draftTimerMode: boolean;
  draftProjectMinutes: Record<string, number>;
  error: string | null;
  openSettings: () => void;
  closeSettings: () => void;
  saveSettings: () => void;
  toggleDraftTimerMode: (enabled: boolean) => void;
  changeDraftMinutes: (pjcode: string, minutes: number) => void;
};

const TIMER_SETTINGS_SERVER_MIGRATION_KEY =
  'tdpm-timer-settings-server-migration-complete';
const TIMER_SETTINGS_REFRESH_INTERVAL_MS = 15_000;

const isSameJsonValue = (a: unknown, b: unknown): boolean =>
  JSON.stringify(a) === JSON.stringify(b);

export const useConsoleTimerSettings = (): ConsoleTimerSettingsState => {
  const [saved, setSaved] = useState<TimerSettings>(readTimerSettings);
  const [isOpen, setIsOpen] = useState(false);
  const [draft, setDraft] = useState<TimerSettings>(saved);
  const [error, setError] = useState<string | null>(null);
  const isOpenRef = useRef(false);
  const localSaveCountRef = useRef(0);
  const latestLocalSaveIdRef = useRef(0);
  const pendingLocalSettingsRef = useRef<{
    settings: TimerSettings;
    saveId: number;
  } | null>(null);

  const postChainRef = useRef<Promise<unknown>>(Promise.resolve());

  const enqueueSettingsPost = useCallback(
    <T>(post: () => Promise<T>): Promise<T> => {
      const result = postChainRef.current.then(post, post);
      postChainRef.current = result.catch(() => undefined);
      return result;
    },
    [],
  );

  useEffect(() => {
    isOpenRef.current = isOpen;
  }, [isOpen]);

  const applyServerSettings = useCallback((settings: TimerSettings): void => {
    setSaved((currentSaved) => {
      if (isSameJsonValue(currentSaved, settings)) return currentSaved;
      if (!isOpenRef.current) setDraft(settings);
      return settings;
    });
  }, []);

  const refreshServerSettings = useCallback(async (): Promise<void> => {
    if (pendingLocalSettingsRef.current !== null) {
      const pending = pendingLocalSettingsRef.current;
      if (
        localSaveCountRef.current > 0 ||
        latestLocalSaveIdRef.current !== pending.saveId
      )
        return;
      try {
        const serverSettings = await enqueueSettingsPost(async () => {
          if (latestLocalSaveIdRef.current !== pending.saveId) return null;
          return saveConsoleTimerSettings(pending.settings);
        });
        if (
          serverSettings !== null &&
          pendingLocalSettingsRef.current?.saveId === pending.saveId &&
          latestLocalSaveIdRef.current === pending.saveId
        ) {
          pendingLocalSettingsRef.current = null;
          applyServerSettings(serverSettings);
        }
      } catch {
        return;
      }
      return;
    }
    if (localSaveCountRef.current > 0) return;
    const refreshStartedAtSaveId = latestLocalSaveIdRef.current;
    const serverSettings = await fetchConsoleTimerSettings();
    if (latestLocalSaveIdRef.current !== refreshStartedAtSaveId) return;
    if (serverSettings !== null) {
      applyServerSettings(serverSettings);
      return;
    }
    if (
      typeof localStorage === 'undefined' ||
      localStorage.getItem(TIMER_SETTINGS_SERVER_MIGRATION_KEY) !== null
    ) {
      return;
    }
    const localSettings = readTimerSettings();
    if (localStorage.getItem(TIMER_SETTINGS_KEY) === null) {
      localStorage.setItem(TIMER_SETTINGS_SERVER_MIGRATION_KEY, '1');
      return;
    }
    try {
      const migratedSettings = await enqueueSettingsPost(() =>
        saveConsoleTimerSettings(localSettings),
      );
      localStorage.setItem(TIMER_SETTINGS_SERVER_MIGRATION_KEY, '1');
      applyServerSettings(migratedSettings);
    } catch (error: unknown) {
      console.error('Failed to migrate console timer settings:', error);
      throw error;
    }
  }, [applyServerSettings, enqueueSettingsPost]);

  useEffect(() => {
    void refreshServerSettings().catch(() => undefined);
    const timer = setInterval(() => {
      void refreshServerSettings().catch(() => undefined);
    }, TIMER_SETTINGS_REFRESH_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [refreshServerSettings]);

  const openSettings = useCallback(() => {
    setSaved((currentSaved) => {
      setDraft(currentSaved);
      return currentSaved;
    });
    setIsOpen(true);
  }, []);

  const closeSettings = useCallback(() => {
    setIsOpen(false);
  }, []);

  const saveSettings = useCallback(() => {
    setError(null);
    setDraft((currentDraft) => {
      writeTimerSettings(currentDraft);
      setSaved(currentDraft);
      const saveId = latestLocalSaveIdRef.current + 1;
      latestLocalSaveIdRef.current = saveId;
      localSaveCountRef.current += 1;
      void enqueueSettingsPost(() => saveConsoleTimerSettings(currentDraft))
        .then((serverSettings) => {
          if (saveId === latestLocalSaveIdRef.current) {
            pendingLocalSettingsRef.current = null;
            applyServerSettings(serverSettings);
          }
        })
        .catch((error: unknown) => {
          if (saveId === latestLocalSaveIdRef.current) {
            pendingLocalSettingsRef.current = {
              settings: currentDraft,
              saveId,
            };
            setError(error instanceof Error ? error.message : String(error));
            console.error('Failed to save console timer settings:', error);
          }
        })
        .finally(() => {
          localSaveCountRef.current -= 1;
        });
      return currentDraft;
    });
    setIsOpen(false);
  }, [applyServerSettings, enqueueSettingsPost]);

  const toggleDraftTimerMode = useCallback((enabled: boolean) => {
    setDraft((prev) => ({ ...prev, timerMode: enabled }));
  }, []);

  const changeDraftMinutes = useCallback((pjcode: string, minutes: number) => {
    setDraft((prev) => ({
      ...prev,
      projectMinutes: { ...prev.projectMinutes, [pjcode]: minutes },
    }));
  }, []);

  return {
    timerMode: saved.timerMode,
    projectMinutes: saved.projectMinutes,
    isOpen,
    draftTimerMode: draft.timerMode,
    draftProjectMinutes: draft.projectMinutes,
    error,
    openSettings,
    closeSettings,
    saveSettings,
    toggleDraftTimerMode,
    changeDraftMinutes,
  };
};
