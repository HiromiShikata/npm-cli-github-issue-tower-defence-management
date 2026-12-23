import { useState } from 'react';

export type ConsoleOfflineSubmitBarItem = {
  id: string;
  label: string;
  reason: string | null;
};

export type ConsoleOfflineSubmitBarFlush = {
  sent: number;
  total: number;
  kind?: 'reconnected' | 'previousLoad';
};

export type ConsoleOfflineSubmitBarProps = {
  isOnline: boolean;
  dataGeneratedAt: string | null;
  nextCheckAt: string | null;
  queued: ConsoleOfflineSubmitBarItem[];
  failed: ConsoleOfflineSubmitBarItem[];
  flush: ConsoleOfflineSubmitBarFlush | null;
  onRetry: (id: string) => void;
  onRetryAll: () => void;
  onDiscard: (id: string) => void;
};

export type ConsoleOfflineSubmitBarState =
  'hidden' | 'offline' | 'flushing' | 'failed' | 'held';

export const formatConsoleOfflineSubmitLabel = (input: {
  itemNumber: number;
  itemTitle: string | null;
  message: string;
}): string =>
  input.itemTitle === null || input.itemTitle === ''
    ? `#${input.itemNumber} ${input.message}`
    : `#${input.itemNumber} ${input.itemTitle} — ${input.message}`;

export const resolveConsoleOfflineSubmitBarState = (
  props: Pick<
    ConsoleOfflineSubmitBarProps,
    'isOnline' | 'queued' | 'failed' | 'flush'
  >,
): ConsoleOfflineSubmitBarState => {
  if (props.failed.length > 0) return 'failed';
  if (!props.isOnline) return 'offline';
  if (props.flush !== null && props.flush.sent < props.flush.total) {
    return 'flushing';
  }
  if (props.queued.length > 0) return 'held';
  return 'hidden';
};

const pad2 = (value: number): string => String(value).padStart(2, '0');

export const formatLocalClock = (iso: string | null): string => {
  if (iso === null) return '--:--';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '--:--';
  return `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
};

export const ConsoleOfflineSubmitBar = (
  props: ConsoleOfflineSubmitBarProps,
) => {
  const [isExpanded, setIsExpanded] = useState(false);
  const state = resolveConsoleOfflineSubmitBarState(props);
  if (state === 'hidden') return null;

  const toggle = (): void => {
    setIsExpanded((previous) => !previous);
  };

  const queuedList = (
    <ol className="console-offline-bar-list">
      {props.queued.map((item) => (
        <li key={item.id} className="console-offline-bar-row">
          <span className="console-offline-bar-row-label">{item.label}</span>
          <button
            type="button"
            className="console-offline-bar-row-action"
            aria-label={`Discard ${item.label}`}
            onClick={() => props.onDiscard(item.id)}
          >
            ✕
          </button>
        </li>
      ))}
    </ol>
  );

  if (state === 'flushing' && props.flush !== null) {
    const current = Math.min(props.flush.sent + 1, props.flush.total);
    return (
      <div className="console-offline-bar" data-state="flushing">
        <div className="console-offline-bar-summary">
          {props.flush.kind === 'previousLoad' ? (
            <>
              <span>
                <span className="console-offline-bar-narrow-hide">
                  Sending{' '}
                </span>
                <span className="console-offline-bar-wide-only">
                  held actions ·{' '}
                </span>
                {current} / {props.flush.total}
              </span>
            </>
          ) : (
            <>
              <span>
                ↻{' '}
                <span className="console-offline-bar-wide-only">
                  Back online ·{' '}
                </span>
                <span className="console-offline-bar-narrow-hide">
                  sending{' '}
                </span>
                {current} / {props.flush.total}
              </span>
            </>
          )}
        </div>
      </div>
    );
  }

  if (state === 'failed') {
    return (
      <div className="console-offline-bar" data-state="failed">
        <div className="console-offline-bar-failed-header">
          <button
            type="button"
            className="console-offline-bar-summary console-offline-bar-summary-failed"
            aria-expanded={isExpanded}
            onClick={toggle}
          >
            ⚠ {props.failed.length}{' '}
            <span className="console-offline-bar-narrow-hide">not sent </span>
            {isExpanded ? '▾' : '▸'}
          </button>
          <button
            type="button"
            className="console-offline-bar-row-action console-offline-bar-hide-when-tight"
            aria-label="Retry all"
            onClick={props.onRetryAll}
          >
            ↻ all
          </button>
        </div>
        {isExpanded && (
          <ul className="console-offline-bar-list">
            <li className="console-offline-bar-row console-offline-bar-show-when-tight">
              <button
                type="button"
                className="console-offline-bar-row-action"
                aria-label="Retry all"
                onClick={props.onRetryAll}
              >
                ↻ all
              </button>
            </li>
            {props.failed.map((item) => (
              <li key={item.id} className="console-offline-bar-row">
                <span className="console-offline-bar-row-label">
                  {item.label}
                </span>
                <span className="console-offline-bar-row-reason">
                  {item.reason ?? ''}
                </span>
                <button
                  type="button"
                  className="console-offline-bar-row-action"
                  aria-label={`Retry ${item.label}`}
                  onClick={() => props.onRetry(item.id)}
                >
                  ↻
                </button>
                <button
                  type="button"
                  className="console-offline-bar-row-action"
                  aria-label={`Discard ${item.label}`}
                  onClick={() => props.onDiscard(item.id)}
                >
                  ✕
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    );
  }

  if (state === 'held') {
    return (
      <div className="console-offline-bar" data-state="held">
        <button
          type="button"
          className="console-offline-bar-summary"
          aria-expanded={isExpanded}
          onClick={toggle}
        >
          <span className="console-offline-bar-wide-only">Held · </span>
          {props.queued.length}{' '}
          <span className="console-offline-bar-narrow-hide">queued </span>
          {isExpanded ? '▾' : '▸'}
        </button>
        {isExpanded && queuedList}
      </div>
    );
  }

  const clock = `data ${formatLocalClock(props.dataGeneratedAt)} · next check ${formatLocalClock(props.nextCheckAt)}`;
  if (props.queued.length === 0) {
    return (
      <div className="console-offline-bar" data-state="offline">
        <div className="console-offline-bar-summary">
          <span>
            ⚡<span className="console-offline-bar-narrow-hide"> Offline</span>
          </span>
          <span className="console-offline-bar-wide-only"> · {clock}</span>
        </div>
      </div>
    );
  }
  return (
    <div className="console-offline-bar" data-state="offline">
      <button
        type="button"
        className="console-offline-bar-summary"
        aria-expanded={isExpanded}
        onClick={toggle}
      >
        <span>
          ⚡<span className="console-offline-bar-narrow-hide"> Offline</span>
        </span>
        <span className="console-offline-bar-wide-only"> · {clock}</span>
        <span>
          {' · '}
          {props.queued.length}{' '}
        </span>
        <span className="console-offline-bar-wide-only">queued </span>
        <span>{isExpanded ? '▾' : '▸'}</span>
      </button>
      {isExpanded && queuedList}
    </div>
  );
};
