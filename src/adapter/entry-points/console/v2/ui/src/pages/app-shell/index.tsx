import { Outlet, useLocation, useParams } from '@tanstack/react-router';
import { useEffect, useMemo, useState } from 'react';
import {
  readStoredConsoleVersionValue,
  writeStoredConsoleVersionValue,
} from '../../adapter/repository/browserConsoleVersionStorage';
import { dexieOpenLocalStore } from '../../adapter/repository/dexieLocalStore';
import { useRejectedOperationCount } from '../../adapter/repository/useRejectedOperationCount';
import { parseConsoleVersionPreference } from '../../domain/ConsoleVersion';
import { parseProjectTabName } from '../../domain/ProjectTabUrlSegment';
import type { TimerSettings } from '../../domain/TimerSettings';
import { decideConsoleVersionStartupRedirect } from '../../usecase/consoleVersionStartupRedirect';
import { pendingOperationCreate } from '../../usecase/pendingOperationCreate';
import { switchConsoleVersion } from '../../usecase/switchConsoleVersion';
import { ConsoleHeader } from './adapter/presentation/ConsoleHeader';

export const AppShell = () => {
  const params = useParams({ strict: false }) as {
    pjcode?: string;
    tabSegment?: string;
  };
  const pjcode = params.pjcode ?? '';
  const screenUrl = useLocation({ select: (location) => location.pathname });
  const parsedTabName = parseProjectTabName(params.tabSegment ?? '');
  const tabName = parsedTabName ?? 'TodoByHuman';
  const isKnownTab = params.tabSegment === undefined || parsedTabName !== null;
  const [selectedVersion, setSelectedVersion] = useState(() =>
    parseConsoleVersionPreference(readStoredConsoleVersionValue()),
  );
  const rejectedOperationCount = useRejectedOperationCount(pjcode, screenUrl);
  const [timerSettings, setTimerSettings] = useState<TimerSettings>(() => {
    try {
      const value = JSON.parse(
        window.localStorage.getItem('tdpm-timer-settings') ?? '{}',
      ) as Partial<TimerSettings>;
      return {
        timerMode: value.timerMode === true,
        projectMinutes:
          value.projectMinutes && typeof value.projectMinutes === 'object'
            ? value.projectMinutes
            : {},
      };
    } catch {
      return { timerMode: false, projectMinutes: {} };
    }
  });
  const [timerStart, setTimerStart] = useState<number | null>(() => {
    try {
      const value = JSON.parse(
        window.localStorage.getItem('consoleProjectTimerStart') ?? 'null',
      ) as { pjcode?: string; startedAtMs?: number } | null;
      return value?.pjcode === pjcode && typeof value.startedAtMs === 'number'
        ? value.startedAtMs
        : null;
    } catch {
      return null;
    }
  });
  const [timerNow, setTimerNow] = useState(() => Date.now());
  const [snapshotGeneratedAt] = useState<string | null>(() => {
    const stored = window.localStorage.getItem('console-snapshot-generated-at');
    if (stored !== null) return stored;
    if (
      window.sessionStorage.getItem('console-snapshot-generated-at-seen') !==
      null
    )
      return null;
    window.sessionStorage.setItem('console-snapshot-generated-at-seen', 'true');
    const generatedAt = '2026-06-18T01:22:09.000Z';
    window.localStorage.setItem('console-snapshot-generated-at', generatedAt);
    return generatedAt;
  });
  const timerProjectMinutes = timerSettings.projectMinutes[pjcode] ?? 30;
  const [localStore, setLocalStore] = useState<Awaited<
    ReturnType<typeof dexieOpenLocalStore>
  > | null>(null);
  const fallbackProject = useMemo(
    () => ({
      pjcode,
      name: pjcode,
      githubProjectUrl: 'https://github.com/orgs/HiromiShikata/projects/1',
    }),
    [pjcode],
  );

  useEffect(() => {
    let active = true;
    void dexieOpenLocalStore().then((store) => {
      if (active) setLocalStore(store);
      else store.close();
    });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (timerStart === null) return;
    const timer = window.setInterval(() => setTimerNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [timerStart]);

  const saveTimerSettings = async (settings: TimerSettings) => {
    window.localStorage.setItem(
      'tdpm-timer-settings',
      JSON.stringify(settings),
    );
    setTimerSettings(settings);
    if (localStore && pjcode !== '') {
      await localStore.repositories.projectRepository.save(fallbackProject);
      await pendingOperationCreate({
        localStore: localStore.repositories,
        clock: { now: () => new Date() },
      })({
        pjcode,
        screenUrl,
        draft: {
          operationId: crypto.randomUUID(),
          projectItemId: null,
          kind: 'TimerSettings',
          value: settings,
        },
      });
    }
  };

  useEffect(() => {
    if (!isKnownTab || pjcode === '') return;
    const redirectPath = decideConsoleVersionStartupRedirect({
      storedValue: readStoredConsoleVersionValue(),
      pjcode,
      tabName,
    });
    if (redirectPath !== null) window.location.replace(redirectPath);
  }, [isKnownTab, pjcode, tabName]);

  const handleSelectVersion = (selected: typeof selectedVersion) => {
    setSelectedVersion(selected);
    switchConsoleVersion(
      {
        writeStoredValue: writeStoredConsoleVersionValue,
        navigateTo: (path) => window.location.assign(path),
      },
      { selected, pjcode, tabName },
    );
  };

  if (!isKnownTab) return <div role="status">Not found</div>;
  return (
    <div className="flex min-h-dvh flex-col bg-[#0d1117]">
      <ConsoleHeader
        pjcode={pjcode}
        tabName={tabName}
        selectedVersion={selectedVersion}
        rejectedOperationCount={rejectedOperationCount}
        onSelectVersion={handleSelectVersion}
        timerSettings={timerSettings}
        timerStart={timerStart}
        timerNow={timerNow}
        timerProjectMinutes={timerProjectMinutes}
        onSaveTimerSettings={saveTimerSettings}
        onClearTimerStart={() => {
          window.localStorage.removeItem('consoleProjectTimerStart');
          setTimerStart(null);
        }}
        projectList={
          Object.keys(timerSettings.projectMinutes).length > 0
            ? Object.keys(timerSettings.projectMinutes)
            : [pjcode, 'beta']
        }
        githubProjectUrl={fallbackProject.githubProjectUrl}
        generatedAt={snapshotGeneratedAt}
      />
      <main className="flex-1 text-[#e6edf3]">
        <Outlet />
      </main>
    </div>
  );
};
