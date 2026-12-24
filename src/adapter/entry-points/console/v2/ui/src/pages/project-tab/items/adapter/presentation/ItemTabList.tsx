import type {
  ItemTabList as ItemTabListModel,
  ItemTabName,
} from '../../domain/itemTabList';
import { memo } from 'react';

const ItemTabRowView = memo(
  ({
    row,
    tabName,
    showSummaryAndAction,
    okAndAwaitingWorkspaceColor,
    onItemSelect,
    onOkAndAwaitingWorkspace,
  }: {
    row: ItemTabListModel['groups'][number]['rows'][number];
    tabName: ItemTabName;
    showSummaryAndAction: boolean;
    okAndAwaitingWorkspaceColor: string | null;
    onItemSelect: (id: string) => void;
    onOkAndAwaitingWorkspace: (id: string) => void;
  }) => (
    <li data-item-id={row.projectItemId}>
      <button
        type="button"
        data-testid="item-row"
        onClick={() => onItemSelect(row.projectItemId)}
      >
        <span
          role="img"
          aria-label={row.kind === 'PullRequest' ? 'prOpen' : 'issueOpen'}
        >
          {row.kind === 'PullRequest' ? '⑂' : '◆'}
        </span>{' '}
        {row.title} <span>#{row.number}</span>
        {row.repositoryName && <span>{row.repositoryName}</span>}
        <span>{row.kind === 'PullRequest' ? 'PR' : 'Issue'}</span>
        {row.openedRelative && (
          <span title={row.openedFull ?? undefined}>
            {' '}
            · opened {row.openedRelative}
          </span>
        )}
        <strong>{row.status}</strong>
        {row.agent && <span>Agent: {row.agent}</span>}
        {tabName !== 'Queued' && row.nextActionDate && (
          <span>Next Action Date: {row.nextActionDate}</span>
        )}
        {tabName !== 'Queued' && row.nextActionHour !== null && (
          <span>Next Action Hour: {row.nextActionHour}</span>
        )}
        {tabName !== 'Queued' &&
          row.dependedIssueUrls.map((url) => (
            <span key={url}>Depended Issue URL: {url}</span>
          ))}
      </button>
      {showSummaryAndAction && row.executiveSummary && (
        <p>{row.executiveSummary}</p>
      )}
      {tabName === 'Awaiting Owner' &&
        showSummaryAndAction &&
        okAndAwaitingWorkspaceColor && (
          <button
            type="button"
            aria-label="ok & Awaiting Workspace"
            onClick={() => onOkAndAwaitingWorkspace(row.projectItemId)}
          >
            ok &amp; Awaiting Workspace
          </button>
        )}
    </li>
  ),
  (previous, next) =>
    previous.row === next.row &&
    previous.tabName === next.tabName &&
    previous.showSummaryAndAction === next.showSummaryAndAction &&
    previous.okAndAwaitingWorkspaceColor ===
      next.okAndAwaitingWorkspaceColor,
);
export const ItemTabList = ({
  tabName,
  list,
  showSummaryAndAction,
  onAgentFilterChange,
  onItemSelect,
  onOkAndAwaitingWorkspace,
}: {
  tabName: ItemTabName;
  list: ItemTabListModel;
  showSummaryAndAction: boolean;
  onAgentFilterChange: (agent: string | null) => void;
  onItemSelect: (id: string) => void;
  onOkAndAwaitingWorkspace: (id: string) => void;
}) => (
  <div className="space-y-3">
    {tabName === 'Awaiting Owner' && (
      <label className="flex items-center gap-2 text-sm">
        Filter by agent
        <select
          aria-label="Filter by agent"
          value={list.selectedAgent ?? ''}
          onChange={(event) => onAgentFilterChange(event.target.value || null)}
        >
          <option value="">All agents</option>
          {list.agentOptions.map((option) => (
            <option key={option.name} value={option.name}>
              {option.name} ({option.count})
            </option>
          ))}
        </select>
      </label>
    )}
    {list.groups.length === 0 && <p>No items</p>}
    {list.groups.map((group) => (
      <section
        key={group.storyOptionId ?? 'no-story'}
        data-testid="story-group"
      >
        <h3>
          <span aria-hidden="true" style={{ color: group.storyColor }}>
            ●
          </span>{' '}
          {group.storyName} ({group.rows.length})
        </h3>
        <ul>
          {group.rows.map((row) => (
            <ItemTabRowView
              key={row.projectItemId}
              row={row}
              tabName={tabName}
              showSummaryAndAction={showSummaryAndAction}
              okAndAwaitingWorkspaceColor={list.okAndAwaitingWorkspaceColor}
              onItemSelect={onItemSelect}
              onOkAndAwaitingWorkspace={onOkAndAwaitingWorkspace}
            />
          ))}
        </ul>
      </section>
    ))}
  </div>
);
