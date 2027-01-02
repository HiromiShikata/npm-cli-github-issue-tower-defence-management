import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { dexieOpenLocalStore } from '../../../../../adapter/repository/dexieLocalStore';
import { findAwaitingWorkspaceStatusOption } from '../../../../../domain/Project';
import type { ScreenData } from '../../../../../usecase/screenData';
import { screenDataReadLatest } from '../../../../../usecase/screenDataReadLatest';
import type { ItemTabName } from '../../domain/itemTabList';
import { readShowExecutiveSummaryAndActionButton } from './awaitingOwnerListSettings';
import {
  itemTabScreenLoad,
  itemTabScreenOk,
  itemTabScreenUndo,
} from './itemTabScreen';

type ItemTabToast = {
  operationId: string;
  message: string;
  remainingSeconds: number;
};

export const useItemTabScreen = ({
  pjcode,
  screenUrl,
  tabName,
}: {
  pjcode: string;
  screenUrl: string;
  tabName: ItemTabName;
}) => {
  const [screen, setScreen] = useState<ScreenData>();
  const [error, setError] = useState<string>();
  const [store, setStore] =
    useState<Awaited<ReturnType<typeof dexieOpenLocalStore>>>();
  const [toast, setToast] = useState<ItemTabToast>();
  const [hiddenProjectItemIds, setHiddenProjectItemIds] = useState<Set<string>>(
    () => new Set(),
  );
  const [saveError, setSaveError] = useState<string>();
  const requestVersion = useRef(0);
  const operationItemIds = useRef(new Map<string, string>());
  const screenRef = useRef<ScreenData | undefined>(undefined);
  screenRef.current = screen;
  const clock = useMemo(() => ({ now: () => new Date() }), []);

  useEffect(() => {
    let active = true;
    let screenDrawnFromStoredSnapshot = false;
    setScreen(undefined);
    setError(undefined);
    setHiddenProjectItemIds(new Set());
    setSaveError(undefined);
    void dexieOpenLocalStore()
      .then(async (opened) => {
        if (!active) return;
        setStore(opened);
        const storedScreen =
          await opened.repositories.screenSnapshotRepository.load(screenUrl);
        if (active && storedScreen) {
          screenDrawnFromStoredSnapshot = true;
          setScreen(storedScreen);
        }
        return itemTabScreenLoad({
          localStore: opened.repositories,
          clock,
          readLatest: screenDataReadLatest({
            localStore: opened.repositories,
            clock,
          }),
        })({ pjcode, screenUrl, tabName, agentFilter: null }).then((result) => {
          if (!active) return;
          if (result.kind === 'read') {
            if (!screenDrawnFromStoredSnapshot) setScreen(result.screen);
          } else {
            setError(`Project ${result.pjcode} is not cached`);
          }
        });
      })
      .catch((caught: unknown) => {
        if (!active) return;
        setError(caught instanceof Error ? caught.message : String(caught));
      });
    return () => {
      active = false;
    };
  }, [clock, pjcode, screenUrl, tabName]);

  const toastOperationId = toast?.operationId;
  useEffect(() => {
    if (!toastOperationId) return;
    const timer = window.setInterval(
      () =>
        setToast((current) =>
          current && current.remainingSeconds > 1
            ? { ...current, remainingSeconds: current.remainingSeconds - 1 }
            : current,
        ),
      1000,
    );
    const expiry = window.setTimeout(() => {
      operationItemIds.current.delete(toastOperationId);
      setToast(undefined);
    }, 5000);
    return () => {
      window.clearInterval(timer);
      window.clearTimeout(expiry);
    };
  }, [toastOperationId]);

  const submit = useCallback(
    async (projectItemId: string) => {
      const currentScreen = screenRef.current;
      if (!store || !currentScreen) return;
      const item = currentScreen.items.find(
        (candidate) => candidate.projectItemId === projectItemId,
      );
      if (!item) return;
      setSaveError(undefined);
      const operationId = crypto.randomUUID();
      const version = ++requestVersion.current;
      operationItemIds.current.set(operationId, projectItemId);
      const status =
        findAwaitingWorkspaceStatusOption(
          currentScreen.project.statusOptions ?? null,
        )?.name ?? 'Awaiting Workspace';
      setHiddenProjectItemIds((current) => new Set(current).add(projectItemId));
      let result: Awaited<ReturnType<ReturnType<typeof itemTabScreenOk>>>;
      try {
        result = await itemTabScreenOk({
          localStore: store.repositories,
          clock,
        })({
          pjcode,
          screenUrl,
          tabName,
          agentFilter: null,
          projectItemId,
          projectItemKind: item.kind,
          repositoryNameWithOwner: item.repositoryNameWithOwner ?? null,
          number: item.number,
          operationId,
          awaitingWorkspaceStatus: status,
        });
      } catch (caught: unknown) {
        setHiddenProjectItemIds((current) => {
          const next = new Set(current);
          next.delete(projectItemId);
          return next;
        });
        setSaveError(caught instanceof Error ? caught.message : String(caught));
        return;
      }
      if ('screen' in result) {
        if (version !== requestVersion.current) return;
        setScreen({
          ...result.screen,
          items: result.screen.items.map((candidate) =>
            candidate.projectItemId === projectItemId ? item : candidate,
          ),
        });
        setToast({
          operationId,
          message: `ok → Awaiting Workspace — ${item.kind === 'PullRequest' ? 'PR ' : ''}${item.repositoryNameWithOwner ?? ''}#${item.number}`,
          remainingSeconds: 5,
        });
      } else {
        setHiddenProjectItemIds((current) => {
          const next = new Set(current);
          next.delete(projectItemId);
          return next;
        });
        setSaveError(`operation ${result.kind}`);
      }
    },
    [clock, pjcode, screenUrl, tabName, store],
  );

  const undo = useCallback(async () => {
    if (!store || !toast) return;
    setSaveError(undefined);
    const currentToast = toast;
    const version = ++requestVersion.current;
    const projectItemId = operationItemIds.current.get(
      currentToast.operationId,
    );
    setToast(undefined);
    setHiddenProjectItemIds((current) => {
      const next = new Set(current);
      if (projectItemId) next.delete(projectItemId);
      return next;
    });
    try {
      const undoOperation = itemTabScreenUndo({
        localStore: store.repositories,
        clock,
      });
      const result = await undoOperation({
        pjcode,
        screenUrl,
        tabName,
        agentFilter: null,
        operationId: currentToast.operationId,
      });
      operationItemIds.current.delete(currentToast.operationId);
      if (version !== requestVersion.current) return;
      if ('screen' in result) {
        setScreen(result.screen);
      } else {
        setSaveError(`operation ${result.kind}`);
      }
    } catch (caught: unknown) {
      setSaveError(caught instanceof Error ? caught.message : String(caught));
    }
  }, [clock, pjcode, screenUrl, store, tabName, toast]);

  const showSummaryAndAction =
    readShowExecutiveSummaryAndActionButton(localStorage);

  return {
    screen,
    error,
    toast,
    hiddenProjectItemIds,
    saveError,
    showSummaryAndAction,
    submit,
    undo,
    setToast,
  };
};
