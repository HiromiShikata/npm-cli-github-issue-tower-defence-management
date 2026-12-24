import { useEffect, useMemo, useRef, useState } from 'react';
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
  const requestVersion = useRef(0);
  const clock = useMemo(() => ({ now: () => new Date() }), []);

  useEffect(() => {
    let active = true;
    setScreen(undefined);
    setError(undefined);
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
    const expiry = window.setTimeout(() => setToast(undefined), 5000);
    return () => {
      window.clearInterval(timer);
      window.clearTimeout(expiry);
    };
  }, [toastOperationId]);

  const submit = async (projectItemId: string) => {
    if (!store || !screen) return;
    const item = screen.items.find(
      (candidate) => candidate.projectItemId === projectItemId,
    );
    if (!item) return;
    const operationId = crypto.randomUUID();
    const version = ++requestVersion.current;
    const status =
      findAwaitingWorkspaceStatusOption(screen.project.statusOptions ?? null)
        ?.name ?? 'Awaiting Workspace';
    setScreen({
      ...screen,
      items: screen.items.filter(
        (candidate) => candidate.projectItemId !== projectItemId,
      ),
    });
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
      setToast({
        operationId,
        message: `ok → Awaiting Workspace — ${item.kind === 'PullRequest' ? 'PR ' : ''}${item.repositoryNameWithOwner ?? ''}#${item.number}`,
        remainingSeconds: 5,
      });
    }
  };

  const undo = async () => {
    if (!store || !toast) return;
    const currentToast = toast;
    const version = ++requestVersion.current;
    setToast(undefined);
    const result = await itemTabScreenUndo({
      localStore: store.repositories,
      clock,
    })({
      pjcode,
      screenUrl,
      tabName,
      agentFilter: null,
      operationId: currentToast.operationId,
    });
    if (version !== requestVersion.current) return;
    if ('screen' in result) setScreen(result.screen);
  };

  return { screen, error, toast, submit, undo, setToast };
};
