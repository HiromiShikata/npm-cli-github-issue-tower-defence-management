import { useCallback, useEffect, useRef, useState } from 'react';
import { fetchProjectReadmeConfig } from '../lib/consoleApi';
import type { ConsoleToastColor } from '../logic/actionToast';
import {
  CONSOLE_PROJECT_SETTINGS_STORAGE_KEY,
  loadConsoleProjectSettings,
  saveConsoleProjectSettings,
  storeConsoleProjectSettingsServerValue,
} from '../logic/consoleProjectSettings';
import {
  flushPersistedConsoleActions,
  notifyConsolePersistedSubmitFailure,
  persistConsoleProjectSettingsActionAndWait,
} from './consoleActionDelivery';
import type { ConsoleOfflineQueuedAction } from './useConsoleActionQueue';
import { SETTINGS_HASH } from './useConsoleNavigation';

export type ConsoleProjectSettingsState = {
  isOpen: boolean;
  isLoading: boolean;
  isSaving: boolean;
  error: string | null;
  inputValues: Record<string, string>;
  open: () => void;
  close: () => void;
  changeInput: (pjcode: string, value: string) => void;
  save: () => Promise<void>;
};

const isSettingsHash = (): boolean =>
  typeof window !== 'undefined' && window.location.hash === SETTINGS_HASH;

const loadStoredProjectCodes = (): string[] => {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(
      CONSOLE_PROJECT_SETTINGS_STORAGE_KEY,
    );
    if (raw === null) return [];
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) return [];
    return Object.entries(parsed)
      .filter(
        ([, value]) => typeof value === 'number' && Number.isFinite(value),
      )
      .map(([pjcode]) => pjcode);
  } catch {
    return [];
  }
};

const createProjectSettingsActionId = (pjcode: string): string => {
  const uniquePart =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  return `project-settings-${pjcode}-${uniquePart}`;
};

export const useConsoleProjectSettings = (
  pjcodes: string[],
): ConsoleProjectSettingsState => {
  const [isOpen, setIsOpen] = useState(isSettingsHash);
  const [isLoading, setIsLoading] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [inputValues, setInputValues] = useState<Record<string, string>>({});
  const originalValuesRef = useRef<Record<string, string>>({});
  const editedPjcodesRef = useRef<Set<string>>(new Set());
  const prevHashRef = useRef<string>('');
  const sessionRef = useRef<{ knownPjcodes: Set<string> } | null>(null);

  useEffect(() => {
    if (!isOpen) {
      sessionRef.current = null;
      return;
    }
    if (sessionRef.current === null) {
      sessionRef.current = { knownPjcodes: new Set<string>() };
      originalValuesRef.current = {};
      const storedPjcodes = loadStoredProjectCodes();
      const storedValues = loadConsoleProjectSettings([
        ...pjcodes,
        ...storedPjcodes,
      ]);
      originalValuesRef.current = storedValues;
      setInputValues(storedValues);
      setIsLoading(false);
      setError(null);
    }
    const session = sessionRef.current;
    const newPjcodes = pjcodes.filter(
      (pjcode) => !session.knownPjcodes.has(pjcode),
    );
    if (newPjcodes.length === 0) return;
    for (const pjcode of newPjcodes) session.knownPjcodes.add(pjcode);
    const storedValues = loadConsoleProjectSettings(newPjcodes);
    const initiallyStoredPjcodes = new Set(
      Object.entries(storedValues)
        .filter(([, value]) => value !== '')
        .map(([pjcode]) => pjcode),
    );
    originalValuesRef.current = {
      ...originalValuesRef.current,
      ...storedValues,
    };
    setInputValues((previous) => ({ ...storedValues, ...previous }));
    for (const pjcode of newPjcodes) {
      void fetchProjectReadmeConfig(pjcode)
        .then(async (config) => {
          if (sessionRef.current !== session) return;
          const value =
            config.maximumPreparingIssuesCount === null
              ? ''
              : String(config.maximumPreparingIssuesCount);
          if (
            value !== '' &&
            !initiallyStoredPjcodes.has(pjcode) &&
            !editedPjcodesRef.current.has(pjcode)
          ) {
            setInputValues((previous) =>
              previous[pjcode] === ''
                ? { ...previous, [pjcode]: value }
                : previous,
            );
          }
          if (value !== '')
            await storeConsoleProjectSettingsServerValue(
              pjcode,
              Number(value),
              initiallyStoredPjcodes.has(pjcode)
                ? Number(storedValues[pjcode])
                : null,
            );
        })
        .catch(() => undefined);
    }
  }, [isOpen, pjcodes]);

  useEffect(
    () => () => {
      sessionRef.current = null;
    },
    [],
  );

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const sync = (): void => {
      const nowSettings = window.location.hash === SETTINGS_HASH;
      if (!nowSettings) setError(null);
      setIsOpen(nowSettings);
    };
    window.addEventListener('popstate', sync);
    window.addEventListener('hashchange', sync);
    return () => {
      window.removeEventListener('popstate', sync);
      window.removeEventListener('hashchange', sync);
    };
  }, []);

  const open = useCallback(() => {
    if (typeof window !== 'undefined') {
      prevHashRef.current = window.location.hash;
      window.history.pushState({}, '', SETTINGS_HASH);
    }
    setIsOpen(true);
  }, []);

  const close = useCallback(() => {
    if (typeof window !== 'undefined') {
      const url = `${window.location.pathname}${window.location.search}${prevHashRef.current}`;
      window.history.replaceState({}, '', url);
    }
    setIsOpen(false);
    setError(null);
  }, []);

  const changeInput = useCallback((pjcode: string, value: string) => {
    editedPjcodesRef.current.add(pjcode);
    setInputValues((previous) => ({ ...previous, [pjcode]: value }));
  }, []);

  const save = useCallback(async () => {
    setIsSaving(true);
    setError(null);
    const changed = Object.entries(inputValues).filter(
      ([pjcode, value]) =>
        editedPjcodesRef.current.has(pjcode) &&
        value !== (originalValuesRef.current[pjcode] ?? '') &&
        !Number.isNaN(Number.parseInt(value, 10)) &&
        Number.parseInt(value, 10) >= 0,
    );
    try {
      saveConsoleProjectSettings(Object.fromEntries(changed));
      await Promise.all(
        changed.map(async ([pjcode, value]) => {
          const action = {
            id: createProjectSettingsActionId(pjcode),
            message: 'Save project settings',
            color: 'blue' as ConsoleToastColor,
            enqueuedAt: Date.now(),
            itemUrl: '',
            projectItemId: `project-settings:${pjcode}`,
            itemNumber: 0,
            itemTitle: null,
            repo: '',
            nameWithOwner: '',
            isPr: false,
            apiPath: '/api/projectsettings',
            requestBody: {
              pjcode,
              maximumPreparingIssuesCount: Number.parseInt(value, 10),
            },
            pjcode,
            maximumPreparingIssuesCount: Number.parseInt(value, 10),
          } as ConsoleOfflineQueuedAction & {
            pjcode: string;
            maximumPreparingIssuesCount: number;
          };
          await persistConsoleProjectSettingsActionAndWait(action);
          if (typeof navigator === 'undefined' || navigator.onLine)
            void flushPersistedConsoleActions({
              onFailed: (failed, cause, kind) => {
                if (kind === 'rejected')
                  notifyConsolePersistedSubmitFailure(failed, cause);
              },
            });
        }),
      );
      close();
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : 'Failed to save settings',
      );
    } finally {
      setIsSaving(false);
    }
  }, [close, inputValues]);

  useEffect(() => {
    if (!isOpen) return;
    const handleEscape = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') close();
    };
    document.addEventListener('keydown', handleEscape);
    return () => document.removeEventListener('keydown', handleEscape);
  }, [isOpen, close]);

  return {
    isOpen,
    isLoading,
    isSaving,
    error,
    inputValues,
    open,
    close,
    changeInput,
    save,
  };
};
