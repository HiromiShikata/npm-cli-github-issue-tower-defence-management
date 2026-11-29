export const CONSOLE_ELAPSED_TIME_MARKER = '<!-- tdpm-console-elapsed-time -->';

export type ConsoleElapsedTimeRecord = {
  openedToActionMs: number;
  action: string;
  value?: string;
};

// One compact JSON object followed by the marker, e.g.
// {"openedToActionMs":79123,"action":"set_status","value":"In Tmux by human"}<!-- tdpm-console-elapsed-time -->
export const formatConsoleElapsedTimeLine = (
  record: ConsoleElapsedTimeRecord,
): string => {
  const fields =
    record.value === undefined
      ? { openedToActionMs: record.openedToActionMs, action: record.action }
      : {
          openedToActionMs: record.openedToActionMs,
          action: record.action,
          value: record.value,
        };
  return `${JSON.stringify(fields)}${CONSOLE_ELAPSED_TIME_MARKER}`;
};

export const appendConsoleElapsedTimeLine = (
  body: string,
  line: string,
): string => `${body}\n\n${line}`;

export const isConsoleElapsedTimeCommentBody = (body: string): boolean =>
  body.includes(CONSOLE_ELAPSED_TIME_MARKER);

export const stripConsoleElapsedTimeLine = (body: string): string => {
  const markerIndex = body.lastIndexOf(CONSOLE_ELAPSED_TIME_MARKER);
  if (markerIndex < 0 || body.slice(markerIndex).includes('\n')) {
    return body;
  }
  const lineStart = body.lastIndexOf('\n\n', markerIndex);
  if (lineStart < 0) {
    return body.includes('\n') ? body : '';
  }
  return body.slice(0, lineStart);
};

export const shouldRecordConsoleElapsedTime = (itemUrl: string): boolean => {
  const match =
    /^https:\/\/github\.com\/([^/]+)\/[^/]+\/(issues|pull)\/\d+$/.exec(itemUrl);
  return match?.[1] === 'HiromiShikata';
};
