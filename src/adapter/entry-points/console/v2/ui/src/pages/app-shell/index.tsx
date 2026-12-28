import { Outlet, useLocation, useParams } from '@tanstack/react-router';
import { useEffect, useRef, useState } from 'react';
import {
  readStoredConsoleVersionValue,
  writeStoredConsoleVersionValue,
} from '../../adapter/repository/browserConsoleVersionStorage';
import { dexieOpenLocalStore } from '../../adapter/repository/dexieLocalStore';
import { DexieLocalStoreDatabase } from '../../adapter/repository/dexieLocalStoreDatabase';
import { createDexieProjectPreparationLimitRepository } from '../../adapter/repository/dexieProjectPreparationLimitRepository';
import { createHttpServerGateway } from '../../adapter/repository/httpServerGateway';
import { useRejectedOperationCount } from '../../adapter/repository/useRejectedOperationCount';
import { parseConsoleVersionPreference } from '../../domain/ConsoleVersion';
import type { Project } from '../../domain/Project';
import {
  isProjectItemInTab,
  type ProjectTabName,
} from '../../domain/ProjectTab';
import { parseProjectTabName } from '../../domain/ProjectTabUrlSegment';
import type { Story } from '../../domain/Story';
import type { TimerSettings } from '../../domain/TimerSettings';
import {
  parseProjectTimerStart,
  resumeOrStartProjectTimer,
  startProjectTimerFresh,
} from '../../usecase/consoleProjectTimerStart';
import { decideConsoleVersionStartupRedirect } from '../../usecase/consoleVersionStartupRedirect';
import { pendingOperationCreate } from '../../usecase/pendingOperationCreate';
import { pendingOperationSendQueue } from '../../usecase/pendingOperationSendQueue';
import { projectPreparationLimitListRead } from '../../usecase/projectPreparationLimitListRead';
import { projectPreparationLimitUpdate } from '../../usecase/projectPreparationLimitUpdate';
import { screenSnapshotReload } from '../../usecase/screenSnapshotReload';
import { switchConsoleVersion } from '../../usecase/switchConsoleVersion';
import { ConsoleHeader } from './adapter/presentation/ConsoleHeader';
import {
  createTaskSaveResultFromSend,
  validateCreateTaskTitle,
  validatePreparingLimitInput,
} from './adapter/presentation/consoleHeaderControls';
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
    if (pjcode === '' || !timerSettings.timerMode) return null;
    const stored = parseProjectTimerStart(
      window.sessionStorage.getItem('consoleProjectTimerStart'),
    );
    if (
      stored === null &&
      window.sessionStorage.getItem('consoleProjectTimerStartInitialized') ===
        'true'
    )
      return null;
    const start = resumeOrStartProjectTimer(stored, pjcode, Date.now());
    if (stored?.pjcode !== pjcode) {
      window.sessionStorage.setItem(
        'consoleProjectTimerStart',
        JSON.stringify(start),
      );
    }
    window.sessionStorage.setItem(
      'consoleProjectTimerStartInitialized',
      'true',
    );
    return start.startedAtMs;
  });
  const [timerNow, setTimerNow] = useState(() => Date.now());
  const [snapshotGeneratedAt] = useState<string | null>(() =>
    window.localStorage.getItem('console-snapshot-generated-at'),
  );
  const previousTimerState = useRef({
    pjcode,
    timerMode: timerSettings.timerMode,
  });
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
  const [stories, setStories] = useState<Story[]>([]);
  const [preparingLimit, setPreparingLimit] = useState<number | null>(null);
  const [createTaskNameWithOwner, setCreateTaskNameWithOwner] = useState<
    string | null
  >(null);
  const sendPendingOperations = async () => {
    if (!localStore || pjcode === '') return null;
    try {
      const result = await pendingOperationSendQueue({
        localStore: localStore.repositories,
        serverGateway: createHttpServerGateway({
          baseUrl: window.location.origin,
          fetch: window.fetch.bind(window),
        }),
      })(pjcode);
      await screenSnapshotReload({
        localStore: localStore.repositories,
        clock: { now: () => new Date() },
      })({ pjcode, screenUrl });
      return result;
    } catch (error) {
      console.error(error);
      return null;
    }
  };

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
      (async () => {
        const database = new DexieLocalStoreDatabase(globalThis.indexedDB);
        try {
          await database.open();
          return await projectPreparationLimitListRead({
            projectPreparationLimitRepository:
              createDexieProjectPreparationLimitRepository(database),
            pendingOperationRepository:
              localStore.repositories.pendingOperationRepository,
          })();
        } finally {
          database.close();
        }
      })(),
    ]).then(([loadedStories, items, heldProjects, preparationLimits]) => {
      if (!active) return;
      const loadedProject = heldProjects.find(
        (candidate) => candidate.pjcode === pjcode,
      );
      setProject(loadedProject);
      setIsProjectLookupDone(true);
      setProjectList(heldProjects.map((candidate) => candidate.pjcode));
      setStories(loadedStories);
      const preparationLimit = preparationLimits?.projects.find(
        (candidate) => candidate.pjcode === pjcode,
      );
      setPreparingLimit(preparationLimit?.maximumPreparingIssuesCount ?? null);
      setCreateTaskNameWithOwner(
        preparationLimit?.repositoryNameWithOwner ?? null,
      );
      const context = {
        assigneeLogin: loadedProject?.assigneeLogin ?? '',
        workflowBlockerStoryName:
          loadedProject?.workflowBlockerStoryName ?? null,
        stories: loadedStories,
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
    const previous = previousTimerState.current;
    if (
      pjcode !== '' &&
      (previous.pjcode !== pjcode ||
        (!previous.timerMode && timerSettings.timerMode))
    ) {
      const start = startProjectTimerFresh(pjcode, Date.now());
      window.sessionStorage.setItem(
        'consoleProjectTimerStart',
        JSON.stringify(start),
      );
      window.sessionStorage.setItem(
        'consoleProjectTimerStartInitialized',
        'true',
      );
      setTimerStart(start.startedAtMs);
    }
    previousTimerState.current = { pjcode, timerMode: timerSettings.timerMode };
  }, [pjcode, timerSettings.timerMode]);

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
      const operationId = crypto.randomUUID();
      await pendingOperationCreate({
        localStore: localStore.repositories,
        clock: { now: () => new Date() },
      })({
        pjcode,
        screenUrl,
        draft: {
          operationId,
          projectItemId: null,
          kind: 'TimerSettings',
          value: settings,
        },
      });
      await sendPendingOperations();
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

  const savePreparingLimit = async (raw: string) => {
    const result = validatePreparingLimitInput(raw);
    if (!result.ok) return result;
    if (!localStore || pjcode === '') return { ok: true as const };
    const previousPreparingLimit = preparingLimit;
    const operationId = crypto.randomUUID();
    setPreparingLimit(result.value);
    await projectPreparationLimitUpdate({
      pendingOperationRepository:
        localStore.repositories.pendingOperationRepository,
      clock: { now: () => new Date() },
    })([
      {
        operationId,
        pjcode,
        maximumPreparingIssuesCount: result.value,
      },
    ]);
    const sendResult = await sendPendingOperations();
    if (sendResult?.rejectedOperationIds.includes(operationId))
      setPreparingLimit(previousPreparingLimit);
    return { ok: true as const };
  };

  const createTask = async (input: {
    title: string;
    body: string;
    storyName: string;
  }) => {
    const titleResult = validateCreateTaskTitle(input.title);
    if (!titleResult.ok) return titleResult;
    if (!localStore || createTaskNameWithOwner === null || pjcode === '') {
      return { ok: false as const, reason: 'Project data is not available.' };
    }
    const operationId = crypto.randomUUID();
    await pendingOperationCreate({
      localStore: localStore.repositories,
      clock: { now: () => new Date() },
    })({
      pjcode,
      screenUrl,
      draft: {
        operationId,
        projectItemId: null,
        kind: 'CreateIssue',
        value: {
          nameWithOwner: createTaskNameWithOwner,
          title: titleResult.title,
          body: input.body,
          storyName: input.storyName,
          agentOptionId: null,
          referenceUrl: null,
        },
      },
    });
    const sendResult = await sendPendingOperations();
    return createTaskSaveResultFromSend(operationId, sendResult);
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
        preparingLimit={preparingLimit}
        createTaskNameWithOwner={createTaskNameWithOwner}
        stories={stories}
        onSavePreparingLimit={savePreparingLimit}
        onCreateTask={createTask}
      />
      <main className="flex-1 text-[#e6edf3]">
        <Outlet />
      </main>
    </div>
  );
};
