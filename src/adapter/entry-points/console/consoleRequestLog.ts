export type ConsoleRequestLogRecord = {
  startedAt: Date;
  method: string;
  pathname: string;
  statusCode: number | null;
  bytesSent: number;
  durationMs: number;
  remoteAddress: string | undefined;
  outcome: 'completed' | 'aborted';
};

export const formatConsoleRequestLogLine = (
  record: ConsoleRequestLogRecord,
): string =>
  `${record.startedAt.toISOString()} consoleRequest: method=${record.method} path=${record.pathname} status=${record.statusCode ?? '-'} bytes=${record.bytesSent} durationMs=${record.durationMs} remote=${record.remoteAddress ?? '-'} outcome=${record.outcome}`;

export const redactConsoleRequestLogPathname = (pathname: string): string =>
  pathname
    .split('/')
    .map((segment) =>
      /^[A-Za-z0-9_-]{20,}$/.test(segment) ? ':redacted' : segment,
    )
    .join('/');
