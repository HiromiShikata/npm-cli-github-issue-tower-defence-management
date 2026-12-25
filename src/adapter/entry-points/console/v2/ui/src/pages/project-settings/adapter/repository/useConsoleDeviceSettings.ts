import { useCallback, useEffect, useState } from 'react';
import {
  type ConsoleDeviceSettings,
  readConsoleDeviceSettings,
  writeConsoleDeviceSettings,
} from '../../../../adapter/repository/browserConsoleDeviceSettingsStorage';
import { DexieLocalStoreDatabase } from '../../../../adapter/repository/dexieLocalStoreDatabase';
import {
  fromPendingOperationRow,
  toPendingOperationRow,
} from '../../../../adapter/repository/dexieLocalStoreMapping';
import { createDexieProjectPreparationLimitRepository } from '../../../../adapter/repository/dexieProjectPreparationLimitRepository';
import { createHttpProjectPreparationLimitGateway } from '../../../../adapter/repository/httpProjectPreparationLimitGateway';
import type { ProjectPreparationLimit } from '../../../../domain/ProjectPreparationLimit';
import type { LocalPendingOperationRepository } from '../../../../usecase/adapter-interface/localPendingOperationRepository';
import { projectPreparationLimitListRead } from '../../../../usecase/projectPreparationLimitListRead';
import { projectPreparationLimitSync } from '../../../../usecase/projectPreparationLimitSync';
import { projectPreparationLimitUpdate } from '../../../../usecase/projectPreparationLimitUpdate';

const readCachedProjectPreparationLimitList = async (): Promise<{
  projects: ProjectPreparationLimit[];
  syncedAt: Date;
} | null> => {
  const request = window.indexedDB.open('tdpm-console-v2');
  const database = await new Promise<IDBDatabase>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  try {
    if (!database.objectStoreNames.contains('projectPreparationLimitLists'))
      return null;
    const transaction = database.transaction(
      'projectPreparationLimitLists',
      'readonly',
    );
    const row = await new Promise<
      { projects?: ProjectPreparationLimit[]; syncedAt?: string } | undefined
    >((resolve, reject) => {
      const getRequest = transaction
        .objectStore('projectPreparationLimitLists')
        .get('current');
      getRequest.onsuccess = () => resolve(getRequest.result);
      getRequest.onerror = () => reject(getRequest.error);
    });
    return row?.projects && row.syncedAt
      ? { projects: row.projects, syncedAt: new Date(row.syncedAt) }
      : null;
  } finally {
    database.close();
  }
};

export const useConsoleDeviceSettings = () => {
  const [settings, setSettings] = useState<ConsoleDeviceSettings>(() =>
    readConsoleDeviceSettings(window.localStorage),
  );
  const [projects, setProjects] = useState<ProjectPreparationLimit[]>([]);
  const [isLoadingProjects, setIsLoadingProjects] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [pendingOperationRepository, setPendingOperationRepository] =
    useState<LocalPendingOperationRepository | null>(null);

  useEffect(() => {
    let isMounted = true;
    let database: DexieLocalStoreDatabase | null = null;
    const loadProjects = async () => {
      try {
        database = new DexieLocalStoreDatabase(window.indexedDB);
        await database.open();
        const localRepository: LocalPendingOperationRepository = {
          listByProject: async (projectCode) =>
            ((await database?.pendingOperations.toArray()) ?? [])
              .filter((row) => row.pjcode === projectCode)
              .map(fromPendingOperationRow),
          find: async (projectCode, operationId) => {
            const row = await database?.pendingOperations.get([
              projectCode,
              operationId,
            ]);
            return row === undefined ? undefined : fromPendingOperationRow(row);
          },
          save: async (projectCode, operation) => {
            await database?.pendingOperations.put(
              toPendingOperationRow(projectCode, operation),
            );
          },
          delete: async (projectCode, operationId) => {
            await database?.pendingOperations.delete([
              projectCode,
              operationId,
            ]);
          },
        };
        if (!isMounted) return;
        setPendingOperationRepository(localRepository);
        const projectRepository =
          createDexieProjectPreparationLimitRepository(database);
        const readLatest = projectPreparationLimitListRead({
          projectPreparationLimitRepository: projectRepository,
          pendingOperationRepository: localRepository,
        });
        let cachedList = await readLatest();
        for (
          let attempt = 0;
          cachedList === null && attempt < 40;
          attempt += 1
        ) {
          await new Promise((resolve) => setTimeout(resolve, 50));
          cachedList = await readLatest();
        }
        if (cachedList === null)
          cachedList = await readCachedProjectPreparationLimitList();
        if (cachedList !== null) {
          setProjects(cachedList.projects);
          setIsLoadingProjects(false);
        }
        const syncResult = await projectPreparationLimitSync({
          projectPreparationLimitRepository: projectRepository,
          projectPreparationLimitGateway:
            createHttpProjectPreparationLimitGateway(window.fetch.bind(window)),
          clock: { now: () => new Date() },
        })({ trigger: 'forced' });
        if (!isMounted) return;
        if (cachedList === null && syncResult.kind === 'synced') {
          const syncedList = await readLatest();
          if (syncedList !== null) setProjects(syncedList.projects);
        }
        setIsLoadingProjects(false);
        if (syncResult.kind !== 'synced') {
          setLoadError('Failed to load settings');
          console.error(
            new Error('Project preparation limits could not be loaded'),
          );
        }
      } catch (error: unknown) {
        if (!isMounted) return;
        setIsLoadingProjects(false);
        setLoadError('Failed to load settings');
        console.error(error);
      }
    };
    void loadProjects();
    return () => {
      isMounted = false;
      database?.close();
    };
  }, []);

  const saveSettings = useCallback(
    async (
      nextSettings: ConsoleDeviceSettings,
      projectInputs: Record<string, string>,
    ) => {
      if (pendingOperationRepository === null)
        throw new Error('Local settings store is unavailable');
      writeConsoleDeviceSettings(window.localStorage, nextSettings);
      setSettings(nextSettings);
      const changes = projects.flatMap((project) => {
        const input = projectInputs[project.pjcode] ?? '';
        if (input === '') return [];
        const count = Number(input);
        if (count === project.maximumPreparingIssuesCount) return [];
        return [
          {
            operationId: crypto.randomUUID(),
            pjcode: project.pjcode,
            maximumPreparingIssuesCount: count,
          },
        ];
      });
      await projectPreparationLimitUpdate({
        pendingOperationRepository,
        clock: { now: () => new Date() },
      })(changes);
    },
    [pendingOperationRepository, projects],
  );

  return {
    settings,
    projects,
    isLoadingProjects,
    loadError,
    saveSettings,
  };
};
