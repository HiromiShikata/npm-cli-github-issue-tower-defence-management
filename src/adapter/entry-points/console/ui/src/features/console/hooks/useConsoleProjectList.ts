import { useCallback, useEffect, useRef, useState } from 'react';
import {
  fetchProjectList,
  saveConsoleWebPushSubscription,
  type ProjectActionableCounts,
  type ProjectListResponse,
} from '../lib/consoleApi';
import type { ConsoleFieldOption, ConsoleStoryEntry } from '../logic/types';
import { CONSOLE_TAB_REFRESH_INTERVAL_MS } from './useConsoleTabData';
import {
  enableConsoleWebPush,
  subscribeConsoleWebPush,
} from '../lib/consoleWebPushSubscription';

export type ConsoleProjectListState = {
  pjcodes: string[];
  projectUrls: Record<string, string> | null;
  fleetTaskCreateUrl: string | null;
  nameWithOwnerByPjcode: Record<string, string> | null;
  disabledPjcodes: string[];
  workflowStoryEntries: ConsoleStoryEntry[] | null;
  workflowAgentOptions: ConsoleFieldOption[] | null;
  actionableCounts: ProjectActionableCounts | null;
  isLoading: boolean;
  error: Error | null;
};

type HeldProjectListValues = Omit<
  ConsoleProjectListState,
  'isLoading' | 'error'
>;

export type ConsoleProjectListResult = ConsoleProjectListState & {
  refetch: () => void;
};

const PROJECT_LIST_RETRY_BASE_MS = 2000;

const isSameJsonValue = (a: unknown, b: unknown): boolean =>
  JSON.stringify(a) === JSON.stringify(b);

export const useConsoleProjectList = (
  enabled: boolean,
  isForegroundLoading: boolean,
): ConsoleProjectListResult => {
  const [pjcodes, setPjcodes] = useState<string[]>([]);
  const [projectUrls, setProjectUrls] = useState<Record<string, string> | null>(
    null,
  );
  const [fleetTaskCreateUrl, setFleetTaskCreateUrl] = useState<string | null>(
    null,
  );
  const [nameWithOwnerByPjcode, setNameWithOwnerByPjcode] = useState<Record<
    string,
    string
  > | null>(null);
  const [disabledPjcodes, setDisabledPjcodes] = useState<string[]>([]);
  const [workflowStoryEntries, setWorkflowStoryEntries] = useState<
    ConsoleStoryEntry[] | null
  >(null);
  const [workflowAgentOptions, setWorkflowAgentOptions] = useState<
    ConsoleFieldOption[] | null
  >(null);
  const [actionableCounts, setActionableCounts] =
    useState<ProjectActionableCounts | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<Error | null>(null);
  const [hasLoaded, setHasLoaded] = useState(false);
  const latestLoadRequestRef = useRef(0);
  const failedAttemptsRef = useRef(0);

  const heldValuesRef = useRef<HeldProjectListValues>({
    pjcodes,
    projectUrls,
    fleetTaskCreateUrl,
    nameWithOwnerByPjcode,
    disabledPjcodes,
    workflowStoryEntries,
    workflowAgentOptions,
    actionableCounts,
  });

  const loadProjectList = useCallback((): void => {
    latestLoadRequestRef.current += 1;
    const requestId = latestLoadRequestRef.current;
    setIsLoading(true);

    fetchProjectList()
      .then((result) => {
        if (latestLoadRequestRef.current === requestId) {
          heldValuesRef.current = {
            pjcodes: result.pjcodes,
            projectUrls: result.projectUrls,
            fleetTaskCreateUrl: result.fleetTaskCreateUrl,
            nameWithOwnerByPjcode: result.nameWithOwnerByPjcode,
            disabledPjcodes: result.disabledPjcodes,
            workflowStoryEntries: result.workflowStoryEntries,
            workflowAgentOptions: result.workflowAgentOptions,
            actionableCounts: result.actionableCounts,
          };
          setPjcodes(result.pjcodes);
          setProjectUrls(result.projectUrls);
          setFleetTaskCreateUrl(result.fleetTaskCreateUrl);
          setNameWithOwnerByPjcode(result.nameWithOwnerByPjcode);
          setDisabledPjcodes(result.disabledPjcodes);
          setWorkflowStoryEntries(result.workflowStoryEntries);
          setWorkflowAgentOptions(result.workflowAgentOptions);
          setActionableCounts(result.actionableCounts);
          if (result.webPushVapidPublicKey !== undefined) {
            const notification =
              'Notification' in globalThis
                ? Notification
                : {
                    permission: 'denied' as NotificationPermission,
                    requestPermission:
                      async (): Promise<NotificationPermission> => 'denied',
                  };
            const serviceWorkerReady =
              'serviceWorker' in navigator
                ? navigator.serviceWorker.ready
                : Promise.resolve({
                    pushManager: {
                      subscribe: async (): Promise<never> => {
                        throw new Error('PushManager is unavailable');
                      },
                    },
                  });
            enableConsoleWebPush();
            void subscribeConsoleWebPush({
              vapidPublicKey: result.webPushVapidPublicKey,
              notification,
              serviceWorkerReady,
              storage: window.localStorage,
              saveSubscription: saveConsoleWebPushSubscription,
            }).catch((cause: unknown) =>
              console.warn('Console web push subscription failed:', cause),
            );
          }
          failedAttemptsRef.current = 0;
          setHasLoaded(true);
          setError(null);
          setIsLoading(false);
        }
      })
      .catch((cause: unknown) => {
        if (latestLoadRequestRef.current === requestId) {
          failedAttemptsRef.current += 1;
          setError(cause instanceof Error ? cause : new Error(String(cause)));
          setIsLoading(false);
        }
      });
  }, []);

  useEffect(() => {
    loadProjectList();
    return () => {
      latestLoadRequestRef.current += 1;
    };
  }, [loadProjectList]);

  useEffect(() => {
    if (hasLoaded || error === null || isLoading) {
      return;
    }
    const delayMs = Math.min(
      PROJECT_LIST_RETRY_BASE_MS *
        2 ** Math.max(0, failedAttemptsRef.current - 1),
      CONSOLE_TAB_REFRESH_INTERVAL_MS,
    );
    const timer = setTimeout(loadProjectList, delayMs);
    return () => {
      clearTimeout(timer);
    };
  }, [hasLoaded, error, isLoading, loadProjectList]);

  const refetch = loadProjectList;

  useEffect(() => {
    if (!enabled || isForegroundLoading) {
      return;
    }
    let cancelled = false;

    const applyWhenChanged = (result: ProjectListResponse): void => {
      const held = heldValuesRef.current;
      if (!isSameJsonValue(held.pjcodes, result.pjcodes)) {
        heldValuesRef.current = {
          ...heldValuesRef.current,
          pjcodes: result.pjcodes,
        };
        setPjcodes(result.pjcodes);
      }
      if (!isSameJsonValue(held.projectUrls, result.projectUrls)) {
        heldValuesRef.current = {
          ...heldValuesRef.current,
          projectUrls: result.projectUrls,
        };
        setProjectUrls(result.projectUrls);
      }
      if (
        !isSameJsonValue(held.fleetTaskCreateUrl, result.fleetTaskCreateUrl)
      ) {
        heldValuesRef.current = {
          ...heldValuesRef.current,
          fleetTaskCreateUrl: result.fleetTaskCreateUrl,
        };
        setFleetTaskCreateUrl(result.fleetTaskCreateUrl);
      }
      if (
        !isSameJsonValue(
          held.nameWithOwnerByPjcode,
          result.nameWithOwnerByPjcode,
        )
      ) {
        heldValuesRef.current = {
          ...heldValuesRef.current,
          nameWithOwnerByPjcode: result.nameWithOwnerByPjcode,
        };
        setNameWithOwnerByPjcode(result.nameWithOwnerByPjcode);
      }
      if (!isSameJsonValue(held.disabledPjcodes, result.disabledPjcodes)) {
        heldValuesRef.current = {
          ...heldValuesRef.current,
          disabledPjcodes: result.disabledPjcodes,
        };
        setDisabledPjcodes(result.disabledPjcodes);
      }
      if (
        !isSameJsonValue(held.workflowStoryEntries, result.workflowStoryEntries)
      ) {
        heldValuesRef.current = {
          ...heldValuesRef.current,
          workflowStoryEntries: result.workflowStoryEntries,
        };
        setWorkflowStoryEntries(result.workflowStoryEntries);
      }
      if (
        !isSameJsonValue(held.workflowAgentOptions, result.workflowAgentOptions)
      ) {
        heldValuesRef.current = {
          ...heldValuesRef.current,
          workflowAgentOptions: result.workflowAgentOptions,
        };
        setWorkflowAgentOptions(result.workflowAgentOptions);
      }
      if (!isSameJsonValue(held.actionableCounts, result.actionableCounts)) {
        heldValuesRef.current = {
          ...heldValuesRef.current,
          actionableCounts: result.actionableCounts,
        };
        setActionableCounts(result.actionableCounts);
      }
    };

    const load = (): void => {
      fetchProjectList()
        .then((result) => {
          if (!cancelled) {
            applyWhenChanged(result);
          }
        })
        .catch((cause: unknown) => {
          if (!cancelled) {
            setError(cause instanceof Error ? cause : new Error(String(cause)));
          }
        });
    };

    const timer = setInterval(load, CONSOLE_TAB_REFRESH_INTERVAL_MS);

    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [enabled, isForegroundLoading]);

  return {
    pjcodes,
    projectUrls,
    fleetTaskCreateUrl,
    nameWithOwnerByPjcode,
    disabledPjcodes,
    workflowStoryEntries,
    workflowAgentOptions,
    actionableCounts,
    isLoading,
    error,
    refetch,
  };
};
