import { useParams } from '@tanstack/react-router';
import { useEffect, useMemo, useRef, useState } from 'react';
import { dexieOpenLocalStore } from '../../adapter/repository/dexieLocalStore';
import { parseProjectTabName } from '../../domain/ProjectTabUrlSegment';
import { createInMemoryClock } from '../../usecase/inMemoryClock';
import type { ScreenData } from '../../usecase/screenData';
import { screenDataReadLatest } from '../../usecase/screenDataReadLatest';
import { ItemTabList } from './items/adapter/presentation/ItemTabList';
import { ItemTabUndoToast } from './items/adapter/presentation/ItemTabUndoToast';
import {
  itemTabScreenLoad,
  itemTabScreenOk,
  itemTabScreenUndo,
} from './items/adapter/repository/itemTabScreen';
import { buildItemTabList, type ItemTabName } from './items/domain/itemTabList';

const itemTabs: Record<string, ItemTabName> = {
  'todo-by-human': 'Todo by human',
  prs: 'Awaiting Owner',
  'failed-preparation': 'Failed Preparation',
  'workflow-blocker': 'Workflow Blocker',
  queued: 'Queued',
};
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
  const clock = useMemo(() => createInMemoryClock(), []);
  useEffect(() => {
    let active = true;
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
        })({ pjcode, screenUrl, tabName, agentFilter: null });
      })
      .then((result) => {
        if (!active || !result) return;
        if ('screen' in result) setState({ screen: result.screen });
        else setState({ error: result.kind });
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
  }, [clock, pjcode, screenUrl, tabName]);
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
    return <p role="alert">Failed to load list: {state.error}</p>;
  if (!state.screen || !store || !list) return <p>Loading list...</p>;
  const submit = async (projectItemId: string) => {
    const item = state.screen?.items.find(
      (candidate) => candidate.projectItemId === projectItemId,
    );
    if (!item) return;
    const operationId = crypto.randomUUID();
    const currentScreen = state.screen;
    if (!currentScreen) return;
    const version = ++requestVersion.current;
    screensBeforeOperation.current.set(operationId, currentScreen);
    setState((current) =>
      current.screen
        ? {
            screen: {
              ...current.screen,
              items: current.screen.items.filter(
                (candidate) => candidate.projectItemId !== projectItemId,
              ),
            },
          }
        : current,
    );
    const awaitingWorkspaceStatus =
      currentScreen.project.statusOptions?.find(
        (option) => option.name.toLowerCase() === 'awaiting workspace',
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
      awaitingWorkspaceStatus,
    });
    if (version !== requestVersion.current) {
      screensBeforeOperation.current.delete(operationId);
      return;
    }
    if ('screen' in result) {
      setState({ screen: result.screen });
      setToast({
        operationId,
        message: `ok → Awaiting Workspace — ${item.kind === 'PullRequest' ? 'PR ' : ''}${item.repositoryNameWithOwner ?? ''}#${item.number}`,
        remainingSeconds: 5,
      });
    } else screensBeforeOperation.current.delete(operationId);
  };
  const undo = async () => {
    if (!toast || !store) return;
    const currentToast = toast;
    const previousScreen = screensBeforeOperation.current.get(
      currentToast.operationId,
    );
    const version = ++requestVersion.current;
    if (previousScreen) setState({ screen: previousScreen });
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
  return (
    <>
      <ItemTabList
        tabName={tabName}
        list={list}
        showSummaryAndAction={
          JSON.parse(
            localStorage.getItem(
              'tdpm-awaiting-owner-list-visibility-settings',
            ) ?? '{"showExecutiveSummaryAndActionButton":true}',
          ).showExecutiveSummaryAndActionButton !== false
        }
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

export const ProjectTabPage = () => {
  const { tabSegment, pjcode } = useParams({ strict: false }) as {
    tabSegment?: string;
    pjcode?: string;
  };
  if (itemTabs[tabSegment ?? ''])
    return (
      <ItemTabPage
        pjcode={pjcode ?? 'unknown'}
        screenUrl={`/projects/${pjcode ?? 'unknown'}/${tabSegment}`}
        tabName={itemTabs[tabSegment ?? '']}
      />
    );
  return <h2>{parseProjectTabName(tabSegment ?? '') ?? 'Not found'}</h2>;
};
