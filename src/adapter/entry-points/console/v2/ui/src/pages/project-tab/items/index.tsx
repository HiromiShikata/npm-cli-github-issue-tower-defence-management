import { useNavigate } from '@tanstack/react-router';
import { useMemo, useState } from 'react';
import { ItemTabList } from './adapter/presentation/ItemTabList';
import { ItemTabUndoToast } from './adapter/presentation/ItemTabUndoToast';
import { useItemTabScreen } from './adapter/repository/useItemTabScreen';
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
  const navigate = useNavigate();
  const [agentFilter, setAgentFilter] = useState<string | null>(null);
  const { screen, error, toast, submit, undo, setToast } = useItemTabScreen({
    pjcode,
    screenUrl,
    tabName,
  });
  const list = useMemo(
    () =>
      screen
        ? buildItemTabList({
            tabName,
            project: screen.project,
            stories: screen.stories,
            items: screen.items,
            now: new Date(),
            agentFilter,
          })
        : null,
    [agentFilter, screen, tabName],
  );
  if (error)
    return (
      <p role="alert" className="console-list-message console-list-error">
        Failed to load list: {error}
      </p>
    );
  if (!screen || !list)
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
        list={list}
        showSummaryAndAction={showSummaryAndAction}
        onAgentFilterChange={setAgentFilter}
        onItemSelect={(projectItemId) =>
          void navigate({
            to: '/projects/$pjcode/items/$projectItemId',
            params: { pjcode, projectItemId },
          })
        }
        onOkAndAwaitingWorkspace={(projectItemId) => void submit(projectItemId)}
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
