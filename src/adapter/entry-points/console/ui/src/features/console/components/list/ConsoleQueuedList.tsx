import { useConsoleProgressiveListRows } from '../../hooks/useConsoleProgressiveListRows';
import {
  type ConsoleListRow,
  resolveStoryColorEnum,
} from '../../logic/grouping';
import type {
  ConsoleFieldOption,
  ConsoleListItem,
  ConsoleStoryColorSource,
} from '../../logic/types';
import { ConsoleQueuedItemRow } from './ConsoleQueuedItemRow';
import { ConsoleStorySummary } from './ConsoleStorySummary';

export type ConsoleQueuedListProps = {
  rows: ConsoleListRow[];
  storyColors: ConsoleStoryColorSource;
  statusOptions: ConsoleFieldOption[];
  agentOptions: ConsoleFieldOption[];
  activeItemId: string | null;
  isLoading: boolean;
  error: string | null;
  onSelectItem: (item: ConsoleListItem) => void;
};

export const ConsoleQueuedList = ({
  rows,
  storyColors,
  statusOptions,
  agentOptions,
  activeItemId,
  isLoading,
  error,
  onSelectItem,
}: ConsoleQueuedListProps) => {
  const visibleRows = useConsoleProgressiveListRows(rows);

  if (error !== null) {
    return (
      <p role="alert" className="console-list-message console-list-error">
        Failed to load list: {error}
      </p>
    );
  }

  if (isLoading) {
    return <p className="console-list-message">Loading list...</p>;
  }

  if (rows.length === 0) {
    return <p className="console-list-empty">No items</p>;
  }

  return (
    <ul className="console-list">
      {visibleRows.map((row) =>
        row.kind === 'group-header' ? (
          <li key={`group:${row.groupKey}`} className="console-list-group">
            <ConsoleStorySummary
              story={row.story}
              count={row.count}
              colorEnum={resolveStoryColorEnum(
                storyColors,
                row.storyOptionId ?? row.story,
              )}
            />
          </li>
        ) : (
          <li
            key={row.item.itemId}
            className="console-list-row console-queued-list-row-content-visibility"
          >
            <ConsoleQueuedItemRow
              item={row.item}
              isActive={row.item.itemId === activeItemId}
              statusOptions={statusOptions}
              agentOptions={agentOptions}
              onSelect={onSelectItem}
            />
          </li>
        ),
      )}
    </ul>
  );
};
