import { useCallback, useEffect, useRef, useState } from 'react';
import { isConsoleOwnerActedOnTab } from '../../../../../../../../domain/usecases/ConsoleAutomaticProjectNavigationDecideUseCase';
import {
  LAST_OPENED_PROJECT_PATH_STORAGE_KEY,
  readConsoleStartUrlValueWhileOffline,
  writeConsoleStartUrlValue,
} from '../lib/consoleStartUrlStorage';
import { writeV1HistoryEntry } from '../lib/v1HistoryEntry';
import { resolveDefaultActiveTab } from '../logic/tabAdvance';
import { CONSOLE_TABS, type ConsoleTabName } from '../logic/types';

const TAB_NAMES = new Set<string>(CONSOLE_TABS.map((tab) => tab.name));

export const parseTabFromPath = (pathname: string): ConsoleTabName | null => {
  const segments = pathname.split('/').filter((segment) => segment.length > 0);
  if (segments.length < 3 || segments[0] !== 'projects') {
    return null;
  }
  const candidate = segments[2];
  return TAB_NAMES.has(candidate) ? (candidate as ConsoleTabName) : null;
};

export const parseItemKeyFromHash = (hash: string): string | null => {
  const prefix = '#item/';
  if (!hash.startsWith(prefix)) {
    return null;
  }
  const encoded = hash.slice(prefix.length);
  if (encoded.length === 0) {
    return null;
  }
  return decodeURIComponent(encoded);
};

export const SETTINGS_HASH = '#settings';

export const parseSettingsFromHash = (hash: string): boolean =>
  hash === SETTINGS_HASH;

export type ConsoleNavigation = {
  activeTab: ConsoleTabName;
  selectedItemKey: string | null;
  tabHref: (tab: ConsoleTabName) => string;
  selectTab: (tab: ConsoleTabName) => void;
  openItem: (itemKey: string) => void;
  closeItem: () => void;
};

export const useConsoleNavigation = (
  pjcode: string | null,
  counts: Record<ConsoleTabName, number>,
  loadedTabs: Set<ConsoleTabName> = new Set(),
  snapshotCounts?: Record<ConsoleTabName, number>,
  timerMode = false,
): ConsoleNavigation => {
  const readState = useCallback((): {
    activeTab: ConsoleTabName;
    selectedItemKey: string | null;
  } => {
    if (typeof window === 'undefined') {
      return {
        activeTab: resolveDefaultActiveTab(counts),
        selectedItemKey: null,
      };
    }
    const fallbackTab = resolveDefaultActiveTab(counts);
    const pathTab = parseTabFromPath(window.location.pathname);
    const lastOpenedPathTab =
      window.location.pathname === '/'
        ? parseTabFromPath(
            readConsoleStartUrlValueWhileOffline(
              LAST_OPENED_PROJECT_PATH_STORAGE_KEY,
            ) ?? '',
          )
        : null;
    return {
      activeTab: pathTab ?? lastOpenedPathTab ?? fallbackTab,
      selectedItemKey: parseItemKeyFromHash(window.location.hash),
    };
  }, [counts]);

  const [state, setState] = useState(readState);
  const scrolledItemKeyRef = useRef<string | null>(null);

  useEffect(() => {
    if (state.selectedItemKey === null) {
      return;
    }
    if (scrolledItemKeyRef.current === state.selectedItemKey) {
      scrolledItemKeyRef.current = null;
      return;
    }
    window.scrollTo({ top: 0 });
  }, [state.selectedItemKey]);
  const pjcodeRef = useRef<string | null>(null);
  pjcodeRef.current = pjcode;

  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }
    const sync = (): void => {
      setState(readState());
    };
    window.addEventListener('popstate', sync);
    window.addEventListener('hashchange', sync);
    return () => {
      window.removeEventListener('popstate', sync);
      window.removeEventListener('hashchange', sync);
    };
  }, [readState]);

  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }
    const urlTab = parseTabFromPath(window.location.pathname);
    const storedPathTab =
      window.location.pathname === '/'
        ? parseTabFromPath(
            readConsoleStartUrlValueWhileOffline(
              LAST_OPENED_PROJECT_PATH_STORAGE_KEY,
            ) ?? '',
          )
        : null;
    const requestedTab = urlTab ?? storedPathTab;
    const hasData = Object.values(counts).some((c) => c > 0);
    const rawCounts = snapshotCounts ?? counts;
    if (requestedTab !== null) {
      if (counts[requestedTab] > 0 || rawCounts[requestedTab] > 0) {
        setState((current) =>
          current.activeTab === requestedTab
            ? current
            : { ...current, activeTab: requestedTab },
        );
        return;
      }
      if (!loadedTabs.has(requestedTab)) {
        return;
      }
      if (!timerMode) {
        setState((current) =>
          current.activeTab === requestedTab
            ? current
            : { ...current, activeTab: requestedTab },
        );
        return;
      }
      const firstNonEmptyOwnerActedTab = CONSOLE_TABS.find(
        (tab) => isConsoleOwnerActedOnTab(tab.name) && counts[tab.name] > 0,
      );
      if (firstNonEmptyOwnerActedTab !== undefined) {
        if (pjcodeRef.current !== null) {
          window.history.replaceState(
            {},
            '',
            `/projects/${pjcodeRef.current}/${firstNonEmptyOwnerActedTab.name}${window.location.search}`,
          );
        }
        setState((current) =>
          current.activeTab === firstNonEmptyOwnerActedTab.name
            ? current
            : { ...current, activeTab: firstNonEmptyOwnerActedTab.name },
        );
        return;
      }
      setState((current) =>
        current.activeTab === requestedTab
          ? current
          : { ...current, activeTab: requestedTab },
      );
      return;
    }
    const fallbackTab = resolveDefaultActiveTab(counts);
    if (hasData && pjcodeRef.current !== null) {
      writeV1HistoryEntry(
        'replace',
        `/projects/${pjcodeRef.current}/${fallbackTab}${window.location.search}`,
      );
    }
    setState((current) =>
      current.activeTab === fallbackTab
        ? current
        : { ...current, activeTab: fallbackTab },
    );
  }, [counts, loadedTabs, snapshotCounts, timerMode]);

  const tabHref = useCallback(
    (tab: ConsoleTabName): string =>
      pjcode === null ? `#${tab}` : `/projects/${pjcode}/${tab}`,
    [pjcode],
  );

  const selectTab = useCallback(
    (tab: ConsoleTabName): void => {
      if (typeof window === 'undefined') {
        setState({ activeTab: tab, selectedItemKey: null });
        return;
      }
      const nextPath = tabHref(tab);
      writeV1HistoryEntry('push', nextPath);
      writeConsoleStartUrlValue(LAST_OPENED_PROJECT_PATH_STORAGE_KEY, nextPath);
      setState({ activeTab: tab, selectedItemKey: null });
    },
    [tabHref],
  );

  const openItem = useCallback((itemKey: string): void => {
    if (typeof window !== 'undefined') {
      window.scrollTo({ top: 0 });
      window.location.hash = `#item/${encodeURIComponent(itemKey)}`;
    }
    scrolledItemKeyRef.current = itemKey;
    setState((current) => ({ ...current, selectedItemKey: itemKey }));
  }, []);

  const closeItem = useCallback((): void => {
    scrolledItemKeyRef.current = null;
    if (typeof window !== 'undefined' && window.location.hash !== '') {
      const url = `${window.location.pathname}${window.location.search}`;
      writeV1HistoryEntry('push', url);
    }
    setState((current) => ({ ...current, selectedItemKey: null }));
  }, []);

  return {
    activeTab: state.activeTab,
    selectedItemKey: state.selectedItemKey,
    tabHref,
    selectTab,
    openItem,
    closeItem,
  };
};
