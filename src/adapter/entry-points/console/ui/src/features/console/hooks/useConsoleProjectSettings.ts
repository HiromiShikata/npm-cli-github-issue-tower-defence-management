import { useCallback, useEffect, useRef, useState } from 'react';
import {
  fetchProjectReadmeConfig,
  postProjectMaxPreparingUpdate,
} from '../lib/consoleApi';
import { durableSubmitQueueStore } from '../lib/durableSubmitQueueStore';
import type { ConsoleToastColor } from '../logic/actionToast';
import {
  CONSOLE_PROJECT_SETTINGS_STORAGE_KEY,
  loadConsoleProjectSettings,
  saveConsoleProjectSettings,
} from '../logic/consoleProjectSettings';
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

const createProjectSettingsActionId = (): string =>
  `project-settings-${Date.now()}-${Math.random().toString(36).slice(2)}`;

const putDurableProjectSettingsAction = durableSubmitQueueStore.putAction.bind(
  durableSubmitQueueStore,
);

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
  const pjcodesRef = useRef<string[]>(pjcodes);
  pjcodesRef.current = pjcodes;

  useEffect(() => {
    if (!isOpen) return;
    let cancelled = false;
    const initialValues = loadConsoleProjectSettings(pjcodesRef.current);
    originalValuesRef.current = initialValues;
    setInputValues(initialValues);
    setIsLoading(false);
    setError(null);
    for (const pjcode of pjcodesRef.current) {
      void fetchProjectReadmeConfig(pjcode)
        .then((config) => {
          if (cancelled) return;
          const value =
            config.maximumPreparingIssuesCount === null
              ? ''
              : String(config.maximumPreparingIssuesCount);
          const stored = loadConsoleProjectSettings([pjcode])[pjcode];
          if (stored === '') {
            setInputValues((previous) =>
              previous[pjcode] === ''
                ? { ...previous, [pjcode]: value }
                : previous,
            );
          }
          if (value !== '' && stored === '') {
            const currentStored = JSON.parse(
              localStorage.getItem(CONSOLE_PROJECT_SETTINGS_STORAGE_KEY) ??
                '{}',
            ) as Record<string, number>;
            currentStored[pjcode] = Number(value);
            localStorage.setItem(
              CONSOLE_PROJECT_SETTINGS_STORAGE_KEY,
              JSON.stringify(currentStored),
            );
          }
        })
        .catch(() => undefined);
    }
    return () => {
      cancelled = true;
    };
  }, [isOpen]);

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
            id: createProjectSettingsActionId(),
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
          await durableSubmitQueueStore.putAction(action);
          await putDurableProjectSettingsAction(action);
          if (navigator.onLine) {
            await postProjectMaxPreparingUpdate({
              pjcode,
              maximumPreparingIssuesCount: Number.parseInt(value, 10),
            });
          }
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
