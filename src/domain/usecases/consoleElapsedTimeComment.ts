import { stripConsoleOperationMarker } from './consoleOperationMarker';

export const CONSOLE_ELAPSED_TIME_MARKER = '<!-- tdpm-console-elapsed-time -->';

export type ConsoleElapsedTimeRecord = {
  openedToActionMs: number;
  action: string;
  value?: string;
};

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
  body = stripConsoleOperationMarker(body);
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

export const consoleSetStatusValueOf = (body: string): string | null => {
  const markerLine = body
    .split('\n')
    .find((line) => line.includes(CONSOLE_ELAPSED_TIME_MARKER));
  if (markerLine === undefined) {
    return null;
  }
  try {
    const fields: unknown = JSON.parse(
      markerLine.slice(0, markerLine.indexOf(CONSOLE_ELAPSED_TIME_MARKER)),
    );
    if (typeof fields !== 'object' || fields === null) {
      return null;
    }
    const action = 'action' in fields ? fields.action : undefined;
    const value = 'value' in fields ? fields.value : undefined;
    return action === 'set_status' && typeof value === 'string' ? value : null;
  } catch {
    return null;
  }
};

export const shouldRecordConsoleElapsedTime = (itemUrl: string): boolean => {
  const match =
    /^https:\/\/github\.com\/([^/]+)\/[^/]+\/(issues|pull)\/\d+$/.exec(itemUrl);
  return match?.[1] === 'HiromiShikata';
};

export const isEmptyElapsedTimeCommentBody = (body: string): boolean =>
  (isConsoleElapsedTimeCommentBody(body) &&
    stripConsoleElapsedTimeLine(body).trim() === '') ||
  /^\[Elapsed time\].*$/.test(stripConsoleOperationMarker(body).trim());
