import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { dexieOpenLocalStore } from '../../../../../adapter/repository/dexieLocalStore';
import { findAwaitingWorkspaceStatusOption } from '../../../../../domain/Project';
import type { ScreenData } from '../../../../../usecase/screenData';
import { screenDataReadLatest } from '../../../../../usecase/screenDataReadLatest';
import type { ItemTabName } from '../../domain/itemTabList';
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
  const [hiddenProjectItemId, setHiddenProjectItemId] = useState<string>();
  const requestVersion = useRef(0);
  const screensBeforeOperation = useRef(new Map<string, ScreenData>());
  const screenRef = useRef<ScreenData | undefined>(undefined);
  screenRef.current = screen;
  const clock = useMemo(() => ({ now: () => new Date() }), []);

  useEffect(() => {
    let active = true;
    setScreen(undefined);
    setError(undefined);
    setHiddenProjectItemId(undefined);
    void dexieOpenLocalStore()
      .then((opened) => {
        if (!active) return;
        setStore(opened);
        return itemTabScreenLoad({
          localStore: opened.repositories,
          clock,
          readLatest: screenDataReadLatest({
            localStore: opened.repositories,
            clock,
          }),
        })({ pjcode, screenUrl, tabName, agentFilter: null }).then((result) => {
          if (!active) return;
          if (result.kind === 'read') setScreen(result.screen);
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
      screensBeforeOperation.current.delete(toastOperationId);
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
      const operationId = crypto.randomUUID();
      const version = ++requestVersion.current;
      screensBeforeOperation.current.set(operationId, currentScreen);
      const status =
        findAwaitingWorkspaceStatusOption(
          currentScreen.project.statusOptions ?? null,
        )?.name ?? 'Awaiting Workspace';
      setHiddenProjectItemId(projectItemId);
      const result = await itemTabScreenOk({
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
      if (version !== requestVersion.current) return;
      if ('screen' in result) {
        setScreen(result.screen);
        setHiddenProjectItemId(undefined);
        setToast({
          operationId,
          message: `ok → Awaiting Workspace — ${item.kind === 'PullRequest' ? 'PR ' : ''}${item.repositoryNameWithOwner ?? ''}#${item.number}`,
          remainingSeconds: 5,
        });
      }
    },
    [clock, pjcode, screenUrl, tabName, store],
  );

  const undo = useCallback(async () => {
    if (!store || !toast) return;
    const currentToast = toast;
    const version = ++requestVersion.current;
    const previousScreen = screensBeforeOperation.current.get(
      currentToast.operationId,
    );
    setToast(undefined);
    setHiddenProjectItemId(undefined);
    if (previousScreen) setScreen(previousScreen);
    void itemTabScreenUndo({
      localStore: store.repositories,
      clock,
    })({
      pjcode,
      screenUrl,
      tabName,
      agentFilter: null,
      operationId: currentToast.operationId,
    }).then((result) => {
      screensBeforeOperation.current.delete(currentToast.operationId);
      if (version !== requestVersion.current) return;
      if ('screen' in result) setScreen(result.screen);
    });
  }, [clock, pjcode, screenUrl, store, tabName, toast]);

  return {
    screen,
    error,
    toast,
    hiddenProjectItemId,
    submit,
    undo,
    setToast,
  };
};
