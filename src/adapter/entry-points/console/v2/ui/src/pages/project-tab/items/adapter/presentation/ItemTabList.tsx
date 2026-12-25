import { Fragment, memo } from 'react';
import type {
  ItemTabList as ItemTabListModel,
  ItemTabName,
} from '../../domain/itemTabList';

type Palette = { dot: string; bg: string; fg: string; border: string };
const PALETTE: Record<string, Palette> = {
  GRAY: {
    dot: '#848d97',
    bg: 'rgba(110,118,129,0.1)',
    fg: '#8b949e',
    border: 'rgba(110,118,129,0.4)',
  },
  BLUE: {
    dot: '#4493f8',
    bg: 'rgba(56,139,253,0.1)',
    fg: '#388bfd',
    border: 'rgba(56,139,253,0.4)',
  },
  GREEN: {
    dot: '#3fb950',
    bg: 'rgba(46,160,67,0.15)',
    fg: '#3fb950',
    border: 'rgba(46,160,67,0.4)',
  },
  YELLOW: {
    dot: '#d29922',
    bg: 'rgba(187,128,9,0.15)',
    fg: '#d29922',
    border: 'rgba(187,128,9,0.4)',
  },
  ORANGE: {
    dot: '#db6d28',
    bg: 'rgba(219,109,40,0.1)',
    fg: '#db6d28',
    border: 'rgba(219,109,40,0.4)',
  },
  RED: {
    dot: '#f85149',
    bg: 'rgba(248,81,73,0.1)',
    fg: '#f85149',
    border: 'rgba(248,81,73,0.4)',
  },
  PINK: {
    dot: '#db61a2',
    bg: 'rgba(219,97,162,0.1)',
    fg: '#db61a2',
    border: 'rgba(219,97,162,0.4)',
  },
  PURPLE: {
    dot: '#a371f7',
    bg: 'rgba(163,113,247,0.1)',
    fg: '#a371f7',
    border: 'rgba(163,113,247,0.4)',
  },
};
const palette = (name: string): Palette => PALETTE[name] ?? PALETTE.GRAY;
const ItemIcon = ({ kind }: { kind: 'Issue' | 'PullRequest' }) => (
  <svg
    viewBox="0 0 16 16"
    width="12"
    height="12"
    fill="#3fb950"
    role="img"
    aria-label={kind === 'PullRequest' ? 'prOpen' : 'issueOpen'}
    style={{ flexShrink: 0 }}
  >
    {kind === 'PullRequest' ? (
      <path d="M1.5 3.25a2.25 2.25 0 1 1 3 2.122v5.256a2.251 2.251 0 1 1-1.5 0V5.372A2.25 2.25 0 0 1 1.5 3.25Zm5.677-.177L9.573.677A.25.25 0 0 1 10 .854V2.5h1A2.5 2.5 0 0 1 13.5 5v5.628a2.251 2.251 0 1 1-1.5 0V5a1 1 0 0 0-1-1h-1v1.646a.25.25 0 0 1-.427.177L7.177 3.427a.25.25 0 0 1 0-.354ZM3.75 2.5a.75.75 0 1 0 0 1.5.75.75 0 0 0 0-1.5Zm0 9.5a.75.75 0 1 0 0 1.5.75.75 0 0 0 0-1.5Zm8.25.75a.75.75 0 1 0 1.5 0 .75 0 0 0-1.5 0Z" />
    ) : (
      <>
        <path d="M8 9.5a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3Z" />
        <path d="M8 0a8 8 0 1 1 0 16A8 8 0 0 1 8 0ZM1.5 8a6.5 6.5 0 1 0 13 0 6.5 6.5 0 0 0-13 0Z" />
      </>
    )}
  </svg>
);
const Badge = ({
  text,
  colorName,
  queued = false,
}: {
  text: string;
  colorName: string;
  queued?: boolean;
}) => (
  <span
    className={
      queued ? 'console-queued-item-badge' : 'console-item-status-badge'
    }
    style={{
      backgroundColor: palette(colorName).bg,
      borderColor: palette(colorName).border,
      color: palette(colorName).fg,
    }}
  >
    {text}
  </span>
);

const sameRow = (
  left: ItemTabListModel['groups'][number]['rows'][number],
  right: ItemTabListModel['groups'][number]['rows'][number],
) =>
  left.projectItemId === right.projectItemId &&
  left.kind === right.kind &&
  left.number === right.number &&
  left.title === right.title &&
  left.repositoryName === right.repositoryName &&
  left.openedRelative === right.openedRelative &&
  left.openedFull === right.openedFull &&
  left.status === right.status &&
  left.statusColor === right.statusColor &&
  left.agent === right.agent &&
  left.agentColor === right.agentColor &&
  left.nextActionDate === right.nextActionDate &&
  left.nextActionHour === right.nextActionHour &&
  left.executiveSummary === right.executiveSummary &&
  left.dependedIssueUrls.length === right.dependedIssueUrls.length &&
  left.dependedIssueUrls.every(
    (url, index) => url === right.dependedIssueUrls[index],
  );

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
  }) => {
    const queued = tabName === 'Queued';
    return (
      <li className="console-list-row" data-item-id={row.projectItemId}>
        <button
          type="button"
          data-testid="item-row"
          className={`console-item-row${queued ? ' console-queued-item-row' : ''}`}
          onClick={() => onItemSelect(row.projectItemId)}
        >
          {queued ? (
            <>
              <ItemIcon kind={row.kind} />
              <span className="console-queued-item-title">{row.title}</span>
              <span className="console-queued-item-badges">
                {row.status && (
                  <Badge text={row.status} colorName={row.statusColor} queued />
                )}
                {row.agent && (
                  <Badge text={row.agent} colorName={row.agentColor} queued />
                )}
              </span>
            </>
          ) : (
            <span className="console-item-meta">
              <span className="console-item-title">
                <ItemIcon kind={row.kind} />
                {row.title}
              </span>
              <span className="console-item-sub">
                <span className="console-item-pill">#{row.number}</span>
                {row.repositoryName && (
                  <span className="console-item-pill">
                    {row.repositoryName}
                  </span>
                )}
                <span className="console-item-pill">
                  {row.kind === 'PullRequest' ? 'PR' : 'Issue'}
                </span>
                {row.openedRelative && (
                  <span
                    className="console-item-opened"
                    title={row.openedFull ?? undefined}
                  >
                    {' '}
                    · opened {row.openedRelative}
                  </span>
                )}
                {row.status && (
                  <Badge text={row.status} colorName={row.statusColor} />
                )}
              </span>
              {(row.nextActionDate ||
                row.nextActionHour !== null ||
                row.dependedIssueUrls.length > 0) && (
                <span className="console-item-fields">
                  {row.nextActionDate && (
                    <span className="console-item-field">
                      <span className="console-item-field-label">
                        Next Action Date
                      </span>
                      {row.nextActionDate}
                    </span>
                  )}
                  {row.nextActionHour !== null && (
                    <span className="console-item-field">
                      <span className="console-item-field-label">
                        Next Action Hour
                      </span>
                      {row.nextActionHour}
                    </span>
                  )}
                  {row.dependedIssueUrls.length > 0 && (
                    <span className="console-item-field">
                      <span className="console-item-field-label">
                        Depended Issue URL
                      </span>
                      {row.dependedIssueUrls.join(', ')}
                    </span>
                  )}
                </span>
              )}
              {row.agent && (
                <span className="console-item-status-agent">
                  <span className="console-item-field">
                    <span className="console-item-field-label">Agent</span>
                    {row.agent}
                  </span>
                </span>
              )}
            </span>
          )}
        </button>
        {showSummaryAndAction && row.executiveSummary && (
          <span className="console-item-executive-summary">
            {row.executiveSummary}
          </span>
        )}
        {tabName === 'Awaiting Owner' &&
          showSummaryAndAction &&
          okAndAwaitingWorkspaceColor && (
            <div className="console-op-group">
              <button
                type="button"
                className="console-op-button"
                style={{
                  color: palette(okAndAwaitingWorkspaceColor).fg,
                  borderColor: palette(okAndAwaitingWorkspaceColor).border,
                  backgroundColor: palette(okAndAwaitingWorkspaceColor).bg,
                }}
                aria-label="ok & Awaiting Workspace"
                onClick={() => onOkAndAwaitingWorkspace(row.projectItemId)}
              >
                ok &amp; Awaiting Workspace
              </button>
            </div>
          )}
      </li>
    );
  },
  (left, right) =>
    sameRow(left.row, right.row) &&
    left.tabName === right.tabName &&
    left.showSummaryAndAction === right.showSummaryAndAction &&
    left.okAndAwaitingWorkspaceColor === right.okAndAwaitingWorkspaceColor,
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
  <div className="console-story-list-container">
    {tabName === 'Awaiting Owner' && list.agentOptions.length > 0 && (
      <div className="console-prs-agent-filter">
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
      </div>
    )}
    {list.groups.length === 0 && <p className="console-list-empty">No items</p>}
    {list.groups.length > 0 && (
      <ul className="console-list">
        {list.groups.map((group) => (
          <Fragment key={group.storyOptionId ?? 'no-story'}>
            <li className="console-group-row" data-testid="story-group">
              <div className="console-group-header">
                <span className="console-storytag">
                  <span
                    className="console-story-dot"
                    style={{ backgroundColor: palette(group.storyColor).dot }}
                  />
                  {group.storyName}
                </span>
                <span className="console-group-count">{group.rows.length}</span>
              </div>
            </li>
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
          </Fragment>
        ))}
      </ul>
    )}
  </div>
);
