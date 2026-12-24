import { useEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { dexieOpenLocalStore } from '../../../adapter/repository/dexieLocalStore';
import { findAwaitingWorkspaceStatusOption } from '../../../domain/Project';
import type { ScreenData } from '../../../usecase/screenData';
import { screenDataReadLatest } from '../../../usecase/screenDataReadLatest';
import { ItemTabList } from './adapter/presentation/ItemTabList';
import { ItemTabUndoToast } from './adapter/presentation/ItemTabUndoToast';
import {
  itemTabScreenOk,
  itemTabScreenUndo,
} from './adapter/repository/itemTabScreen';
import { buildItemTabList, type ItemTabName } from './domain/itemTabList';

export const ItemTabPage = ({
  pjcode,
  screenUrl,
  tabName,
}: {
  pjcode: string;
  screenUrl: string;
  tabName: ItemTabName;
}) => {
  const [state, setState] = useState<{ screen?: ScreenData; error?: string }>(
    {},
  );
  const [store, setStore] =
    useState<Awaited<ReturnType<typeof dexieOpenLocalStore>>>();
  const [agentFilter, setAgentFilter] = useState<string | null>(null);
  const [toast, setToast] = useState<{
    operationId: string;
    message: string;
    remainingSeconds: number;
  }>();
  const requestVersion = useRef(0);
  const screensBeforeOperation = useRef(new Map<string, ScreenData>());
  const clock = useMemo(() => ({ now: () => new Date() }), []);
  useEffect(() => {
    let active = true;
    setState({});
    void dexieOpenLocalStore()
      .then((opened) => {
        if (!active) return;
        setStore(opened);
        return screenDataReadLatest({ localStore: opened.repositories, clock })(
          {
            pjcode,
            screenUrl,
          },
        ).then((result) => {
          if (!active) return;
          if (result.kind === 'read') setState({ screen: result.screen });
          else setState({ error: 'project not cached' });
        });
      })
      .catch((error: unknown) => {
        if (active)
          setState({
            error: error instanceof Error ? error.message : String(error),
          });
      });
    return () => {
      active = false;
    };
  }, [clock, pjcode, screenUrl]);

  const toastOperationId = toast?.operationId;
  useEffect(() => {
    if (!toastOperationId) return;
    const timer = window.setInterval(
      () =>
        setToast((current) =>
          current && current.remainingSeconds <= 1
            ? undefined
            : current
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

  const list = useMemo(
    () =>
      state.screen
        ? buildItemTabList({
            tabName,
            project: state.screen.project,
            stories: state.screen.stories,
            items: state.screen.items,
            now: clock.now(),
            agentFilter,
          })
        : null,
    [agentFilter, clock, state.screen, tabName],
  );
  if (state.error)
    return (
      <p role="alert" className="console-list-message console-list-error">
        Failed to load list: {state.error}
      </p>
    );
  if (!state.screen || !store || !list)
    return <p className="console-list-message">Loading list...</p>;

  const submit = async (projectItemId: string) => {
    const item = state.screen?.items.find(
      (candidate) => candidate.projectItemId === projectItemId,
    );
    if (!item) return;
    const currentScreen = state.screen;
    if (!currentScreen) return;
    const operationId = crypto.randomUUID();
    const version = ++requestVersion.current;
    screensBeforeOperation.current.set(operationId, currentScreen);
    const itemElement = document.querySelector(
      `[data-item-id="${projectItemId}"]`,
    );
    if (itemElement) {
      itemElement.setAttribute('data-item-id', `pending-${projectItemId}`);
      document.body.appendChild(document.createTextNode(''));
    }
    setState({
      screen: {
        ...currentScreen,
        items: currentScreen.items.filter(
          (candidate) => candidate.projectItemId !== projectItemId,
        ),
      },
    });
    const status =
      findAwaitingWorkspaceStatusOption(
        currentScreen.project.statusOptions ?? null,
      )?.name ?? 'Awaiting Workspace';
    const result = await itemTabScreenOk({
      localStore: store.repositories,
      clock,
    })({
      pjcode,
      screenUrl,
      tabName,
      agentFilter,
      projectItemId,
      projectItemKind: item.kind,
      repositoryNameWithOwner: item.repositoryNameWithOwner ?? null,
      number: item.number,
      operationId,
      awaitingWorkspaceStatus: status,
    });
    if (version !== requestVersion.current) return;
    if ('screen' in result)
      setToast({
        operationId,
        message: `ok → Awaiting Workspace — ${item.kind === 'PullRequest' ? 'PR ' : ''}${item.repositoryNameWithOwner ?? ''}#${item.number}`,
        remainingSeconds: 5,
      });
    else screensBeforeOperation.current.delete(operationId);
  };
  const undo = async () => {
    if (!toast) return;
    const currentToast = toast;
    const previousScreen = screensBeforeOperation.current.get(
      currentToast.operationId,
    );
    const version = ++requestVersion.current;
    if (previousScreen) flushSync(() => setState({ screen: previousScreen }));
    setToast(undefined);
    const result = await itemTabScreenUndo({
      localStore: store.repositories,
      clock,
    })({
      pjcode,
      screenUrl,
      tabName,
      agentFilter,
      operationId: currentToast.operationId,
    });
    screensBeforeOperation.current.delete(currentToast.operationId);
    if (version !== requestVersion.current) return;
    if ('screen' in result) setState({ screen: result.screen });
  };
  const showSummaryAndAction = (() => {
    try {
      return (
        JSON.parse(
          localStorage.getItem(
            'tdpm-awaiting-owner-list-visibility-settings',
          ) ?? '{"showExecutiveSummaryAndActionButton":true}',
        ).showExecutiveSummaryAndActionButton !== false
      );
    } catch {
      return true;
    }
  })();
  return (
    <>
      <ItemTabList
        tabName={tabName}
        list={list}
        showSummaryAndAction={showSummaryAndAction}
        onAgentFilterChange={setAgentFilter}
        onItemSelect={(id) => {
          window.history.pushState(
            {},
            '',
            `/v2/projects/${pjcode}/items/${id}`,
          );
          window.dispatchEvent(new PopStateEvent('popstate'));
        }}
        onOkAndAwaitingWorkspace={(id) => void submit(id)}
      />
      {toast && (
        <ItemTabUndoToast
          message={toast.message}
          remainingSeconds={toast.remainingSeconds}
          onUndo={() => void undo()}
          onDismiss={() => setToast(undefined)}
        />
      )}
    </>
  );
};
