import * as fs from 'fs';
import * as path from 'path';
import { CONSOLE_LIST_TAB_NAMES } from './consoleTabNames';
import { readProjectTimer } from './consoleProjectTimerStore';
import {
  selectConsoleSyncDelta,
  type ConsoleSyncPayload,
} from './consoleSyncPayload';

export { CONSOLE_LIST_TAB_NAMES };

export type ConsoleDataRoute =
  | { kind: 'list'; pjcode: string; tab: string }
  | { kind: 'sync'; pjcode: string; sinceRevision?: number | null }
  | { kind: 'detail'; pjcode: string; tab: string; key: string }
  | { kind: 'in-tmux'; pjcode: string; relativePath: string };

const SAFE_SEGMENT = /^[A-Za-z0-9._-]+$/;

const isSafeSegment = (segment: string): boolean =>
  SAFE_SEGMENT.test(segment) && !segment.startsWith('.');

export const parseConsoleDataRoute = (
  requestPath: string,
  searchParams?: URLSearchParams,
): ConsoleDataRoute | null => {
  const segments = requestPath
    .split('/')
    .filter((segment) => segment.length > 0);
  if (segments.length < 3 || segments[0] !== 'projects') {
    return null;
  }
  const pjcode = segments[1];
  if (!isSafeSegment(pjcode)) {
    return null;
  }
  const tab = segments[2];
  if (!isSafeSegment(tab)) {
    return null;
  }
  if (tab === 'in-tmux-by-human') {
    const rest = segments.slice(3);
    if (rest.length === 0 || rest.some((segment) => !isSafeSegment(segment))) {
      return null;
    }
    return { kind: 'in-tmux', pjcode, relativePath: rest.join('/') };
  }
  if (tab === 'sync.json' && segments.length === 3) {
    const since = searchParams?.get('since') ?? null;
    return since !== null && /^(0|[1-9]\d*)$/.test(since)
      ? { kind: 'sync', pjcode, sinceRevision: Number(since) }
      : { kind: 'sync', pjcode };
  }
  if (!CONSOLE_LIST_TAB_NAMES.some((name) => name === tab)) {
    return null;
  }
  if (segments.length === 4 && segments[3] === 'list.json') {
    return { kind: 'list', pjcode, tab };
  }
  if (segments.length === 5 && segments[3] === 'detail') {
    const key = segments[4];
    if (!isSafeSegment(key) || !key.endsWith('.json')) {
      return null;
    }
    return { kind: 'detail', pjcode, tab, key };
  }
  return null;
};

type ReadJsonResult = { found: false } | { found: true; data: unknown };

const readJsonFile = (filePath: string): ReadJsonResult => {
  let raw: string;
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) {
      return { found: false };
    }
    raw = fs.readFileSync(filePath, 'utf-8');
  } catch {
    return { found: false };
  }
  const data: unknown = JSON.parse(raw);
  return { found: true, data };
};

export type ConsoleDataResponse = {
  statusCode: number;
  contentType: string;
  body: string;
  entityTag?: string;
};

const withTimerInEveryList = (
  syncData: unknown,
  timerData: ReturnType<typeof readProjectTimer>,
): unknown => {
  if (
    timerData === null ||
    syncData === null ||
    typeof syncData !== 'object' ||
    !('lists' in syncData) ||
    syncData.lists === null ||
    typeof syncData.lists !== 'object'
  )
    return syncData;
  const endsAtMs =
    new Date(timerData.startedAt).getTime() + timerData.durationSeconds * 1000;
  const lists: Record<string, unknown> = {};
  for (const [tab, list] of Object.entries(syncData.lists)) {
    lists[tab] =
      list !== null && typeof list === 'object'
        ? Object.assign({}, list, {
            timerEndsAt: new Date(endsAtMs).toISOString(),
            timerTotalSeconds: timerData.durationSeconds,
          })
        : list;
  }
  return Object.assign({}, syncData, { lists });
};

export const consoleSyncTagOf = (
  revision: number,
  timerData: { startedAt: string; durationSeconds: number } | null,
): string =>
  timerData === null
    ? `${revision}:no-timer`
    : `${revision}:${timerData.startedAt}/${timerData.durationSeconds}`;

export const buildConsoleDataResponse = (
  consoleDataOutputDir: string,
  route: ConsoleDataRoute,
  knownSyncTag: string | null = null,
): ConsoleDataResponse => {
  if (route.kind === 'sync') {
    const syncResult = readJsonFile(
      path.join(consoleDataOutputDir, route.pjcode, 'sync.json'),
    );
    if (!syncResult.found) return notFoundJson();
    const timerData = readProjectTimer(consoleDataOutputDir, route.pjcode);
    if (!isConsoleSyncPayload(syncResult.data))
      return okJson(withTimerInEveryList(syncResult.data, timerData));
    const syncTag = consoleSyncTagOf(syncResult.data.revision, timerData);
    const sinceRevision = route.sinceRevision ?? null;
    if (sinceRevision !== null && knownSyncTag === syncTag)
      return notModifiedJson(syncTag);
    const responseData =
      sinceRevision !== null
        ? selectConsoleSyncDelta(syncResult.data, sinceRevision)
        : syncResult.data;
    return okJson(
      Object.assign({}, withTimerInEveryList(responseData, timerData), {
        syncTag,
      }),
    );
  }
  if (route.kind === 'list') {
    const filePath = path.join(
      consoleDataOutputDir,
      route.pjcode,
      route.tab,
      'list.json',
    );
    const listResult = readJsonFile(filePath);
    if (!listResult.found) {
      return notFoundJson();
    }
    const timerData = readProjectTimer(consoleDataOutputDir, route.pjcode);
    if (timerData !== null) {
      const endsAtMs =
        new Date(timerData.startedAt).getTime() +
        timerData.durationSeconds * 1000;
      const listData =
        listResult.data !== null && typeof listResult.data === 'object'
          ? listResult.data
          : {};
      const enriched = Object.assign({}, listData, {
        timerEndsAt: new Date(endsAtMs).toISOString(),
        timerTotalSeconds: timerData.durationSeconds,
      });
      return okJson(enriched);
    }
    return okJson(listResult.data);
  }
  if (route.kind === 'detail') {
    const filePath = path.join(
      consoleDataOutputDir,
      route.pjcode,
      route.tab,
      'detail',
      route.key,
    );
    const detailResult = readJsonFile(filePath);
    if (!detailResult.found) {
      return notFoundJson();
    }
    return okJson(detailResult.data);
  }
  const inTmuxFilePath = path.join(
    consoleDataOutputDir,
    route.pjcode,
    'in-tmux-by-human',
    route.relativePath,
  );
  const inTmuxResult = readJsonFile(inTmuxFilePath);
  if (!inTmuxResult.found) {
    return notFoundJson();
  }
  return okJson(inTmuxResult.data);
};

const okJson = (data: unknown): ConsoleDataResponse => ({
  statusCode: 200,
  contentType: 'application/json; charset=utf-8',
  body: JSON.stringify(data),
});

const notModifiedJson = (syncTag: string): ConsoleDataResponse => ({
  statusCode: 304,
  contentType: 'application/json; charset=utf-8',
  body: '',
  entityTag: `"${syncTag}"`,
});

const notFoundJson = (): ConsoleDataResponse => ({
  statusCode: 404,
  contentType: 'text/plain; charset=utf-8',
  body: 'Not Found',
});

const isConsoleSyncPayload = (value: unknown): value is ConsoleSyncPayload =>
  typeof value === 'object' &&
  value !== null &&
  'revision' in value &&
  typeof value.revision === 'number' &&
  'details' in value &&
  Array.isArray(value.details) &&
  'lists' in value &&
  typeof value.lists === 'object' &&
  value.lists !== null &&
  'detailProjectItemIds' in value &&
  Array.isArray(value.detailProjectItemIds);
