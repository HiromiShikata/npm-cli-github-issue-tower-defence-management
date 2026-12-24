import { useNavigate } from '@tanstack/react-router';
import { useCallback, useMemo, useRef, useState } from 'react';
import { ItemTabList } from './adapter/presentation/ItemTabList';
import { ItemTabUndoToast } from './adapter/presentation/ItemTabUndoToast';
import { useItemTabScreen } from './adapter/repository/useItemTabScreen';
import {
  buildItemTabList,
  type ItemTabList as ItemTabListModel,
  type ItemTabName,
} from './domain/itemTabList';

export const ItemTabPage = ({
  pjcode,
  screenUrl,
  tabName,
}: {
  pjcode: string;
  screenUrl: string;
  tabName: ItemTabName;
}) => {
  const navigate = useNavigate();
  const [agentFilter, setAgentFilter] = useState<string | null>(null);
  const listCache = useRef(new Map<string, ItemTabListModel>());
  const {
    screen,
    error,
    toast,
    hiddenProjectItemId,
    submit,
    undo,
    setToast,
  } = useItemTabScreen({ pjcode, screenUrl, tabName });
  const handleItemSelect = useCallback(
    (projectItemId: string) =>
      void navigate({
        to: '/projects/$pjcode/items/$projectItemId',
        params: { pjcode, projectItemId },
      }),
    [navigate, pjcode],
  );
  const handleOkAndAwaitingWorkspace = useCallback(
    (projectItemId: string) => void submit(projectItemId),
    [submit],
  );
  const list = useMemo(() => {
    if (!screen) return null;
    const itemKey = screen.items
      .map(
        (item) =>
          `${item.projectItemId}:${item.updatedAt.getTime()}:${item.status}:${item.title}`,
      )
      .join('|');
    const cacheKey = `${tabName}:${agentFilter ?? ''}:${itemKey}`;
    const cached = listCache.current.get(cacheKey);
    if (cached) return cached;
    const built = buildItemTabList({
      tabName,
      project: screen.project,
      stories: screen.stories,
      items: screen.items,
      now: new Date(),
      agentFilter,
    });
    listCache.current.set(cacheKey, built);
    return built;
  }, [agentFilter, screen, tabName]);
  const displayedList = useMemo(() => {
    if (!list || !hiddenProjectItemId) return list;
    return {
      ...list,
      groups: list.groups
        .map((group) => ({
          ...group,
          rows: group.rows.filter(
            (row) => row.projectItemId !== hiddenProjectItemId,
          ),
        }))
        .filter((group) => group.rows.length > 0),
    };
  }, [hiddenProjectItemId, list]);
  if (error)
    return (
      <p role="alert" className="console-list-message console-list-error">
        Failed to load list: {error}
      </p>
    );
  if (!screen || !displayedList)
    return <p className="console-list-message">Loading list...</p>;
  let showSummaryAndAction = true;
  try {
    showSummaryAndAction =
      JSON.parse(
        localStorage.getItem('tdpm-awaiting-owner-list-visibility-settings') ??
          '{"showExecutiveSummaryAndActionButton":true}',
      ).showExecutiveSummaryAndActionButton !== false;
  } catch {
    showSummaryAndAction = true;
  }
  return (
    <>
      <ItemTabList
        tabName={tabName}
        list={displayedList}
        showSummaryAndAction={showSummaryAndAction}
        onAgentFilterChange={setAgentFilter}
        onItemSelect={handleItemSelect}
        onOkAndAwaitingWorkspace={handleOkAndAwaitingWorkspace}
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
