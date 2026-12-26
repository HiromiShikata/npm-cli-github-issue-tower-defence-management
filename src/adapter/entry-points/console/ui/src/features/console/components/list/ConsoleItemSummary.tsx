import {
  pauseConsoleItemDetailPrefetchForRow,
  resumeConsoleItemDetailPrefetchForRow,
  warmStoredConsoleItemVideos,
} from '../../lib/consoleItemDetailPrefetch';
import { badgeStyle } from '../../logic/colors';
import { formatFullTimestamp } from '../../logic/relativeTime';
import type { ConsoleFieldOption, ConsoleListItem } from '../../logic/types';
import { ConsoleRelativeTime } from '../common/ConsoleRelativeTime';
import { ConsoleItemIcon } from '../detail/ConsoleItemIcon';

export type ConsoleListItemRowProps = {
  item: ConsoleListItem;
  isActive: boolean;
  now?: number;
  statusOptions?: ConsoleFieldOption[];
  onSelect: (item: ConsoleListItem) => void;
};

export const ConsoleItemSummary = ({
  item,
  isActive,
  now,
  statusOptions = [],
  onSelect,
}: ConsoleListItemRowProps) => {
  const warmStoredMedia = (): void => {
    void warmStoredConsoleItemVideos(item.url).catch((cause: unknown) => {
      console.warn(`Failed to warm stored media for ${item.url}:`, cause);
    });
    pauseConsoleItemDetailPrefetchForRow();
  };

  return (
    <button
      type="button"
      className="console-item-row"
      aria-current={isActive ? 'true' : undefined}
      data-active={isActive ? 'true' : undefined}
      onMouseEnter={warmStoredMedia}
      onMouseLeave={resumeConsoleItemDetailPrefetchForRow}
      onPointerDown={warmStoredMedia}
      onPointerCancel={resumeConsoleItemDetailPrefetchForRow}
      onClick={() => onSelect(item)}
    >
      <span className="console-item-meta">
        <span className="console-item-title">
          <ConsoleItemIcon
            isPr={item.isPr}
            state="open"
            merged={false}
            isDraft={false}
            stateReason=""
          />
          {item.title}
        </span>
        <span className="console-item-sub">
          <span className="console-item-pill">#{item.number}</span>
          {item.repo !== '' && (
            <span className="console-item-pill">{item.repo}</span>
          )}
          <span className="console-item-pill">
            {item.isPr ? 'PR' : 'Issue'}
          </span>
          {item.createdAt !== '' && (
            <span className="console-item-opened">
              {' · opened '}
              <span
                className="console-item-createdat"
                title={formatFullTimestamp(item.createdAt)}
              >
                <ConsoleRelativeTime iso={item.createdAt} now={now} />
              </span>
            </span>
          )}
          {item.status !== null && item.status !== '' && (
            <span
              className="console-item-status-badge"
              style={badgeStyle(
                statusOptions.find((o) => o.name === item.status)?.color ??
                  null,
              )}
            >
              {item.status}
            </span>
          )}
        </span>
        {(item.nextActionDate !== null ||
          item.nextActionHour !== null ||
          item.dependedIssueUrls.length > 0) && (
          <span className="console-item-fields">
            {item.nextActionDate !== null && (
              <span className="console-item-field">
                <span className="console-item-field-label">
                  Next Action Date
                </span>
                {item.nextActionDate.slice(0, 10)}
              </span>
            )}
            {item.nextActionHour !== null && (
              <span className="console-item-field">
                <span className="console-item-field-label">
                  Next Action Hour
                </span>
                {item.nextActionHour}
              </span>
            )}
            {item.dependedIssueUrls.length > 0 && (
              <span className="console-item-field">
                <span className="console-item-field-label">
                  Depended Issue URL
                </span>
                {item.dependedIssueUrls.join(', ')}
              </span>
            )}
          </span>
        )}
        {item.agent !== null && item.agent !== '' && (
          <span className="console-item-status-agent">
            <span className="console-item-field">
              <span className="console-item-field-label">Agent</span>
              {item.agent}
            </span>
          </span>
        )}
      </span>
    </button>
  );
};
