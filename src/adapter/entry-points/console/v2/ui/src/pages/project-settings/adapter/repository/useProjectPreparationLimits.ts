import { useCallback, useEffect, useState } from 'react';
import { dexieOpenLocalStore } from '../../../../adapter/repository/dexieLocalStore';
import { createHttpProjectPreparationLimitGateway } from '../../../../adapter/repository/httpProjectPreparationLimitGateway';
import { createHttpServerGateway } from '../../../../adapter/repository/httpServerGateway';
import type { ProjectPreparationLimit } from '../../../../domain/ProjectPreparationLimit';
import { parseProjectPreparationLimitInput } from '../../../../domain/ProjectPreparationLimit';
import { projectPreparationLimitListRead } from '../../../../usecase/projectPreparationLimitListRead';
import { projectPreparationLimitSync } from '../../../../usecase/projectPreparationLimitSync';
import { projectPreparationLimitUpdate } from '../../../../usecase/projectPreparationLimitUpdate';
import { projectSyncOnAppStart } from '../../../../usecase/projectSyncOnAppStart';

export const useProjectPreparationLimits = () => {
  const [projects, setProjects] = useState<ProjectPreparationLimit[]>([]);
  const [isLoadingProjects, setIsLoadingProjects] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [localStore, setLocalStore] = useState<Awaited<
    ReturnType<typeof dexieOpenLocalStore>
  > | null>(null);

  useEffect(() => {
    let isMounted = true;
    let openedStore: Awaited<ReturnType<typeof dexieOpenLocalStore>> | null =
      null;

    const loadProjects = async () => {
      let hasCachedProjects = false;
      try {
        openedStore = await dexieOpenLocalStore();
        if (!isMounted) {
          openedStore.close();
          return;
        }
        setLocalStore(openedStore);
        const readLatest = projectPreparationLimitListRead({
          projectPreparationLimitRepository:
            openedStore.repositories.projectPreparationLimitRepository,
          pendingOperationRepository:
            openedStore.repositories.pendingOperationRepository,
        });
        const cachedList = await readLatest();
        if (cachedList !== null) {
          hasCachedProjects = true;
          setProjects(cachedList.projects);
          setIsLoadingProjects(false);
        }
        const syncResult = await projectPreparationLimitSync({
          projectPreparationLimitRepository:
            openedStore.repositories.projectPreparationLimitRepository,
          projectPreparationLimitGateway:
            createHttpProjectPreparationLimitGateway(window.fetch.bind(window)),
          clock: { now: () => new Date() },
        })({ trigger: 'forced' });
        if (!isMounted) return;
        if (!hasCachedProjects && syncResult.kind === 'synced') {
          const syncedList = await readLatest();
          if (syncedList !== null) setProjects(syncedList.projects);
        }
        setIsLoadingProjects(false);
        if (!hasCachedProjects && syncResult.kind === 'notReached') {
          setLoadError('Failed to load settings');
          console.error(
            new Error('Project preparation limits could not be loaded'),
          );
        }
      } catch (error: unknown) {
        if (!isMounted) return;
        setIsLoadingProjects(false);
        if (!hasCachedProjects) setLoadError('Failed to load settings');
        console.error(error);
      }
    };

    void loadProjects();
    return () => {
      isMounted = false;
      openedStore?.close();
    };
  }, []);

  const saveProjectPreparationLimits = useCallback(
    async (projectInputs: Record<string, string>) => {
      const changes = projects.flatMap((project) => {
        const parsedInput = parseProjectPreparationLimitInput(
          projectInputs[project.pjcode] ?? '',
        );
        if (
          parsedInput.kind !== 'count' ||
          parsedInput.maximumPreparingIssuesCount ===
            project.maximumPreparingIssuesCount
        ) {
          return [];
        }
        return [
          {
            operationId: crypto.randomUUID(),
            pjcode: project.pjcode,
            maximumPreparingIssuesCount:
              parsedInput.maximumPreparingIssuesCount,
          },
        ];
      });
      if (changes.length === 0) return;
      if (localStore === null)
        throw new Error('Local settings store is unavailable');
      await projectPreparationLimitUpdate({
        pendingOperationRepository:
          localStore.repositories.pendingOperationRepository,
        clock: { now: () => new Date() },
      })(changes);
      if (!navigator.onLine) return;
      void dexieOpenLocalStore()
        .then((syncStore) => {
          const sync = projectSyncOnAppStart({
            localStore: syncStore.repositories,
            serverGateway: createHttpServerGateway({
              baseUrl: window.location.origin,
              fetch: window.fetch.bind(window),
            }),
            clock: { now: () => new Date() },
            isOnline: () => navigator.onLine,
          });
          return Promise.all(
            [...new Set(changes.map((change) => change.pjcode))].map((pjcode) =>
              sync(pjcode),
            ),
          ).finally(() => syncStore.close());
        })
        .catch((error: unknown) => {
          console.error(error);
        });
    },
    [localStore, projects],
  );

  return {
    projects,
    isLoadingProjects,
    loadError,
    saveProjectPreparationLimits,
  };
};
