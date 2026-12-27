import { Outlet, useLocation, useParams } from '@tanstack/react-router';
import { useEffect, useState } from 'react';
import {
  readStoredConsoleVersionValue,
  writeStoredConsoleVersionValue,
} from '../../adapter/repository/browserConsoleVersionStorage';
import { dexieOpenLocalStore } from '../../adapter/repository/dexieLocalStore';
import { useRejectedOperationCount } from '../../adapter/repository/useRejectedOperationCount';
import { parseConsoleVersionPreference } from '../../domain/ConsoleVersion';
import type { Project } from '../../domain/Project';
import {
  isProjectItemInTab,
  type ProjectTabName,
} from '../../domain/ProjectTab';
import { parseProjectTabName } from '../../domain/ProjectTabUrlSegment';
import type { TimerSettings } from '../../domain/TimerSettings';
import { decideConsoleVersionStartupRedirect } from '../../usecase/consoleVersionStartupRedirect';
import { pendingOperationCreate } from '../../usecase/pendingOperationCreate';
import { switchConsoleVersion } from '../../usecase/switchConsoleVersion';
import { ConsoleHeader } from './adapter/presentation/ConsoleHeader';
import { heldProjectsRead } from './adapter/repository/heldProjectCodesRead';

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
        window.sessionStorage.getItem('consoleProjectTimerStart') ?? 'null',
      ) as { pjcode?: string; startedAtMs?: number } | null;
      return value?.pjcode === pjcode && typeof value.startedAtMs === 'number'
        ? value.startedAtMs
        : null;
    } catch {
      return null;
    }
  });
  const [timerNow, setTimerNow] = useState(() => Date.now());
  const [snapshotGeneratedAt] = useState<string | null>(() =>
    window.localStorage.getItem('console-snapshot-generated-at'),
  );
  const timerProjectMinutes = timerSettings.projectMinutes[pjcode] ?? 30;
  const [localStore, setLocalStore] = useState<Awaited<
    ReturnType<typeof dexieOpenLocalStore>
  > | null>(null);
  const [project, setProject] = useState<Project | undefined>(undefined);
  const [isProjectLookupDone, setIsProjectLookupDone] = useState(false);
  const [projectList, setProjectList] = useState<string[]>([]);
  const [tabCounts, setTabCounts] = useState<
    Partial<Record<ProjectTabName, number>>
  >({});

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
    if (!localStore || pjcode === '') return;
    let active = true;
    void Promise.all([
      localStore.repositories.storyRepository.listByProject(pjcode),
      localStore.repositories.projectItemRepository.listByProject(pjcode),
      heldProjectsRead(),
    ]).then(([stories, items, heldProjects]) => {
      if (!active) return;
      const loadedProject = heldProjects.find(
        (candidate) => candidate.pjcode === pjcode,
      );
      setProject(loadedProject);
      setIsProjectLookupDone(true);
      setProjectList(heldProjects.map((candidate) => candidate.pjcode));
      const context = {
        assigneeLogin: loadedProject?.assigneeLogin ?? '',
        workflowBlockerStoryName:
          loadedProject?.workflowBlockerStoryName ?? null,
        stories,
        now: new Date(),
      };
      setTabCounts(
        Object.fromEntries(
          (
            [
              'TodoByHuman',
              'AwaitingOwner',
              'FailedPreparation',
              'WorkflowBlocker',
              'Queued',
              'Stories',
            ] as const
          ).map((tab) => [
            tab,
            items.filter((item) => isProjectItemInTab(tab, item, context))
              .length,
          ]),
        ),
      );
    });
    return () => {
      active = false;
    };
  }, [localStore, pjcode]);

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
          window.sessionStorage.removeItem('consoleProjectTimerStart');
          setTimerStart(null);
        }}
        projectList={projectList}
        githubProjectUrl={project?.githubProjectUrl}
        generatedAt={snapshotGeneratedAt}
        tabCounts={tabCounts}
        isLoading={localStore === null || !isProjectLookupDone}
      />
      <main className="flex-1 text-[#e6edf3]">
        <Outlet />
      </main>
    </div>
  );
};
