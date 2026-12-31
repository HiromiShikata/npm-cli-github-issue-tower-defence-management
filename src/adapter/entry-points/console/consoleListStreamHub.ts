import * as fs from 'fs';
import * as http from 'http';
import * as path from 'path';
import { CONSOLE_WRITE_LOCK_STALE_TIMEOUT_MS } from '../handlers/consoleListsWriter';
import { CONSOLE_LIST_TAB_NAMES } from './consoleTabNames';
import type { ConsoleSyncService } from './consoleSyncDelivery';

export type OpenConsoleListStreamParams = {
  response: http.ServerResponse;
  pjcode: string;
  since: number | null;
  dataDirectory: string;
  syncService: ConsoleSyncService;
  browserKey: string;
  stalledClientTimeoutMs?: number;
};

type OpenStream = {
  response: http.ServerResponse;
  cursor: number;
  dataDirectory: string;
  pjcode: string;
  syncService: ConsoleSyncService;
  stalledClientTimeoutMs: number;
  stalledTimer: NodeJS.Timeout | null;
  drainListener: (() => void) | null;
  heartbeatTimer: NodeJS.Timeout | null;
  initialFull: boolean;
  browserKey: string;
  closed: boolean;
};

type ProjectWatcher = {
  streams: Set<OpenStream>;
  timer: NodeJS.Timeout;
  signature: string;
  publishPending: boolean;
};

const streamsByProject = new Map<string, Set<OpenStream>>();
const watchersByProject = new Map<string, ProjectWatcher>();
const streamCountsByBrowser = new Map<string, number>();
const MAX_STREAMS_PER_BROWSER = 4;
const POLL_INTERVAL_MS = 200;
const HEARTBEAT_INTERVAL_MS = 15000;
const DEFAULT_STALLED_CLIENT_TIMEOUT_MS = 30000;

const projectKey = (dataDirectory: string, pjcode: string): string =>
  `${dataDirectory}\u0000${pjcode}`;

const listSourcePaths = (dataDirectory: string, pjcode: string): string[] => {
  const projectDirectory = path.join(dataDirectory, pjcode);
  return [
    ...CONSOLE_LIST_TAB_NAMES.map((tab) =>
      path.join(projectDirectory, tab, 'list.json'),
    ),
    path.join(projectDirectory, 'timer.json'),
  ];
};

const sourceSignature = (dataDirectory: string, pjcode: string): string =>
  listSourcePaths(dataDirectory, pjcode)
    .map((filePath) => {
      try {
        const stat = fs.statSync(filePath);
        return `${filePath}:${stat.mtimeMs}:${stat.size}:${stat.ino}`;
      } catch {
        return `${filePath}:missing`;
      }
    })
    .join('|');

const lockIsActive = (dataDirectory: string, pjcode: string): boolean => {
  try {
    const stat = fs.statSync(
      path.join(dataDirectory, pjcode, '.console-list-write.lock'),
    );
    return Date.now() - stat.mtimeMs < CONSOLE_WRITE_LOCK_STALE_TIMEOUT_MS;
  } catch {
    return false;
  }
};

const removeBrowserSlot = (browserKey: string): void => {
  const count = streamCountsByBrowser.get(browserKey) ?? 0;
  if (count <= 1) streamCountsByBrowser.delete(browserKey);
  else streamCountsByBrowser.set(browserKey, count - 1);
};

const clearStalledState = (stream: OpenStream): void => {
  if (stream.stalledTimer !== null) clearTimeout(stream.stalledTimer);
  stream.stalledTimer = null;
  if (stream.drainListener !== null) {
    stream.response.off('drain', stream.drainListener);
    stream.drainListener = null;
  }
};

const closeStream = (stream: OpenStream): void => {
  if (stream.closed) return;
  stream.closed = true;
  clearStalledState(stream);
  if (stream.heartbeatTimer !== null) clearInterval(stream.heartbeatTimer);
  stream.heartbeatTimer = null;
  const key = projectKey(stream.dataDirectory, stream.pjcode);
  const streams = streamsByProject.get(key);
  streams?.delete(stream);
  if (streams?.size === 0) streamsByProject.delete(key);
  removeBrowserSlot(stream.browserKey);
  const watcher = watchersByProject.get(key);
  if (watcher !== undefined && watcher.streams.size === 0) {
    clearInterval(watcher.timer);
    watchersByProject.delete(key);
  }
};

const sendResync = (
  stream: OpenStream,
  latestRevision: number,
  reason: string,
): void => {
  if (stream.closed) return;
  closeStream(stream);
  stream.response.write(
    `event: resync\ndata: ${JSON.stringify({ latestRevision, reason })}\n\n`,
  );
  stream.response.end();
};

const armStalledClient = (stream: OpenStream): void => {
  clearStalledState(stream);
  stream.drainListener = () => {
    clearStalledState(stream);
    publishStream(stream);
  };
  stream.response.once('drain', stream.drainListener);
  stream.stalledTimer = setTimeout(() => {
    if (stream.response.writableNeedDrain) stream.response.destroy();
  }, stream.stalledClientTimeoutMs);
};

const sendPatch = (stream: OpenStream, body: unknown): void => {
  if (
    typeof body !== 'object' ||
    body === null ||
    Array.isArray(body) ||
    !('revision' in body) ||
    typeof body.revision !== 'number' ||
    body.revision <= stream.cursor
  ) {
    return;
  }
  stream.cursor = body.revision;
  const frame = `id: ${body.revision}\nevent: patch\ndata: ${JSON.stringify(body)}\n\n`;
  writeOrArmStalledClient(stream, frame);
};

const writeOrArmStalledClient = (stream: OpenStream, chunk: string): void => {
  if (!stream.response.write(chunk)) armStalledClient(stream);
};

function publishStream(stream: OpenStream): void {
  if (stream.closed || stream.response.writableNeedDrain) return;
  if (lockIsActive(stream.dataDirectory, stream.pjcode)) {
    const watcher = watchersByProject.get(
      projectKey(stream.dataDirectory, stream.pjcode),
    );
    if (watcher !== undefined) watcher.publishPending = true;
    return;
  }
  try {
    const result = stream.syncService.readLists(
      stream.dataDirectory,
      stream.pjcode,
      stream.initialFull ? null : stream.cursor,
    );
    if (result.kind === 'invalid') return;
    if (
      typeof result.body === 'object' &&
      result.body !== null &&
      !Array.isArray(result.body) &&
      'mode' in result.body &&
      result.body.mode === 'full' &&
      !stream.initialFull
    ) {
      const latestRevision =
        'revision' in result.body && typeof result.body.revision === 'number'
          ? result.body.revision
          : stream.cursor;
      sendResync(
        stream,
        latestRevision,
        stream.cursor > latestRevision
          ? 'since is ahead of the latest revision'
          : 'since is older than the retained history',
      );
      return;
    }
    stream.initialFull = false;
    sendPatch(stream, result.body);
  } catch (error) {
    console.error('Console list stream source failed', error);
  }
}

const publishProject = (watcher: ProjectWatcher): void => {
  for (const stream of [...watcher.streams]) publishStream(stream);
};

const pollProject = (
  watcher: ProjectWatcher,
  dataDirectory: string,
  pjcode: string,
): void => {
  const signature = sourceSignature(dataDirectory, pjcode);
  if (signature !== watcher.signature) {
    watcher.signature = signature;
    watcher.publishPending = true;
    return;
  }
  if (watcher.publishPending && !lockIsActive(dataDirectory, pjcode)) {
    watcher.publishPending = false;
    publishProject(watcher);
  }
};

const startWatcher = (
  key: string,
  dataDirectory: string,
  pjcode: string,
  streams: Set<OpenStream>,
): void => {
  const watcher: ProjectWatcher = {
    streams,
    timer: setInterval(
      () => pollProject(watcher, dataDirectory, pjcode),
      POLL_INTERVAL_MS,
    ),
    signature: sourceSignature(dataDirectory, pjcode),
    publishPending: false,
  };
  watchersByProject.set(key, watcher);
};

export const hasOpenListStream = (pjcode: string): boolean =>
  [...streamsByProject.entries()].some(
    ([key, streams]) => key.endsWith(`\u0000${pjcode}`) && streams.size > 0,
  );

export const openConsoleListStream = (
  params: OpenConsoleListStreamParams,
): void => {
  if (
    params.since !== null &&
    (!Number.isSafeInteger(params.since) || params.since < 0)
  ) {
    params.response.writeHead(400, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    });
    params.response.end(
      JSON.stringify({ error: 'since must be a non-negative integer' }),
    );
    return;
  }
  const browserCount = streamCountsByBrowser.get(params.browserKey) ?? 0;
  if (browserCount >= MAX_STREAMS_PER_BROWSER) {
    params.response.writeHead(503, { 'Retry-After': '1' });
    params.response.end();
    return;
  }
  if (!lockIsActive(params.dataDirectory, params.pjcode)) {
    try {
      params.syncService.readLists(params.dataDirectory, params.pjcode, null);
    } catch (error) {
      console.error('Console list stream source failed', error);
      params.response.writeHead(500, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      params.response.end(
        JSON.stringify({ error: 'Console sync source is unavailable' }),
      );
      return;
    }
  }
  params.response.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-store',
    ...(params.response.req?.httpVersionMajor !== 2
      ? { Connection: 'keep-alive' }
      : {}),
  });
  params.response.flushHeaders();
  const stream: OpenStream = {
    response: params.response,
    cursor: params.since ?? -1,
    dataDirectory: params.dataDirectory,
    pjcode: params.pjcode,
    syncService: params.syncService,
    stalledClientTimeoutMs:
      params.stalledClientTimeoutMs ?? DEFAULT_STALLED_CLIENT_TIMEOUT_MS,
    stalledTimer: null,
    drainListener: null,
    heartbeatTimer: null,
    initialFull: params.since === null,
    closed: false,
    browserKey: params.browserKey,
  };
  const key = projectKey(params.dataDirectory, params.pjcode);
  const streams = streamsByProject.get(key) ?? new Set<OpenStream>();
  streamsByProject.set(key, streams);
  streams.add(stream);
  streamCountsByBrowser.set(params.browserKey, browserCount + 1);
  stream.heartbeatTimer = setInterval(() => {
    if (!stream.closed && !stream.response.writableNeedDrain) {
      writeOrArmStalledClient(stream, ': heartbeat\n\n');
    }
  }, HEARTBEAT_INTERVAL_MS);
  params.response.once('close', () => closeStream(stream));
  if (!watchersByProject.has(key)) {
    startWatcher(key, params.dataDirectory, params.pjcode, streams);
  }
  publishStream(stream);
};
