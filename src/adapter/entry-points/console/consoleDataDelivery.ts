import * as fs from 'fs';
import * as path from 'path';
import { CONSOLE_LIST_TAB_NAMES } from './consoleTabNames';
import { readProjectTimer } from './consoleProjectTimerStore';

export { CONSOLE_LIST_TAB_NAMES };

export type ConsoleDataRoute =
  | { kind: 'list'; pjcode: string; tab: string }
  | { kind: 'detail'; pjcode: string; tab: string; key: string }
  | { kind: 'in-tmux'; pjcode: string; relativePath: string };

const SAFE_SEGMENT = /^[A-Za-z0-9._-]+$/;

const isSafeSegment = (segment: string): boolean =>
  SAFE_SEGMENT.test(segment) && !segment.startsWith('.');

export const parseConsoleDataRoute = (
  requestPath: string,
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
};

type ConsoleSyncRevision = {
  revision: number;
  fingerprint: string;
  snapshot: Record<string, unknown>;
  details: Array<{
    projectItemId: string;
    revision: number;
    updatedAt: string;
    detail: object;
  }>;
};
type ConsoleSyncChange = {
  revision: number;
  changedRows: Array<{
    tab: string;
    itemId: string;
    rowRevision: number;
    row: unknown;
  }>;
  removedRows: Array<{ tab: string; itemId: string }>;
  removedDetails: string[];
};

export type ConsoleSyncRevisionStore = {
  nextRevision: () => number;
  get: (pjcode: string) => {
    current: ConsoleSyncRevision | null;
    changes: ConsoleSyncChange[];
  };
  set: (
    pjcode: string,
    value: { current: ConsoleSyncRevision; changes: ConsoleSyncChange[] },
  ) => void;
};

export const createConsoleSyncRevisionStore = (
  seedRevision = Date.now(),
): ConsoleSyncRevisionStore => {
  let revision = seedRevision;
  const entries = new Map<
    string,
    { current: ConsoleSyncRevision | null; changes: ConsoleSyncChange[] }
  >();
  return {
    nextRevision: () => {
      revision += 1;
      return revision;
    },
    get: (pjcode) => entries.get(pjcode) ?? { current: null, changes: [] },
    set: (pjcode, value) => entries.set(pjcode, value),
  };
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const readRequiredJson = (filePath: string): unknown => {
  const raw = fs.readFileSync(filePath, 'utf8');
  const parsed: unknown = JSON.parse(raw);
  return parsed;
};
const rowId = (row: unknown): string | null => {
  if (!isRecord(row)) return null;
  const value = row;
  const id = value.projectItemId ?? value.itemId;
  return typeof id === 'string' ? id : null;
};
const loadSyncSource = (
  directory: string,
  pjcode: string,
): {
  snapshot: Record<string, unknown>;
  details: Array<{
    projectItemId: string;
    revision: number;
    updatedAt: string;
    detail: object;
  }>;
} => {
  const projectDirectory = path.join(directory, pjcode);
  const snapshot: Record<string, unknown> = {};
  let sourceCount = 0;
  for (const tab of CONSOLE_LIST_TAB_NAMES) {
    const filePath = path.join(projectDirectory, tab, 'list.json');
    if (!fs.existsSync(filePath)) continue;
    const value = readRequiredJson(filePath);
    if (!isRecord(value)) throw new Error('Malformed console list source');
    snapshot[tab] = Array.isArray(value.items) ? value.items : value;
    sourceCount++;
  }
  if (sourceCount === 0)
    throw new Error(`Missing list source for project ${pjcode}`);
  const details: Array<{
    projectItemId: string;
    revision: number;
    updatedAt: string;
    detail: object;
  }> = [];
  for (const tab of Object.keys(snapshot)) {
    const detailDirectory = path.join(projectDirectory, tab, 'detail');
    if (!fs.existsSync(detailDirectory)) continue;
    for (const name of fs.readdirSync(detailDirectory).sort()) {
      if (!name.endsWith('.json')) continue;
      const detailPath = path.join(detailDirectory, name);
      const value = readRequiredJson(detailPath);
      if (!isRecord(value)) throw new Error(`Malformed detail source: ${name}`);
      const detail = value;
      const projectItemId =
        typeof detail.projectItemId === 'string'
          ? detail.projectItemId
          : name.slice(0, -5);
      details.push({
        projectItemId,
        revision: 0,
        updatedAt: fs.statSync(detailPath).mtime.toISOString(),
        detail,
      });
    }
  }
  return { snapshot, details };
};

const syncSourceFingerprint = (
  source: ReturnType<typeof loadSyncSource>,
): string =>
  JSON.stringify({
    snapshot: source.snapshot,
    details: source.details.map(({ projectItemId, detail }) => ({
      projectItemId,
      detail,
    })),
  });

export const buildConsoleSyncResponse = (
  directory: string,
  pjcode: string,
  since: number | null,
  limit: number,
  cursor: string | null,
  kind: 'lists' | 'details' = 'details',
  revisionStore: ConsoleSyncRevisionStore = createConsoleSyncRevisionStore(),
): { response: ConsoleDataResponse; oversized: boolean } => {
  const source = loadSyncSource(directory, pjcode);
  const fingerprint = syncSourceFingerprint(source);
  const entry = revisionStore.get(pjcode);
  let current = entry.current;
  let changes = entry.changes;
  if (current?.fingerprint !== fingerprint) {
    const revision = revisionStore.nextRevision();
    const previousDetails = new Map(
      (current?.details ?? []).map((detail) => [detail.projectItemId, detail]),
    );
    source.details = source.details.map((detail) => {
      const previous = previousDetails.get(detail.projectItemId);
      return previous !== undefined
        ? {
            ...detail,
            revision: previous.revision,
            updatedAt: previous.updatedAt,
          }
        : { ...detail, revision };
    });
    const oldSnapshot = current?.snapshot ?? {};
    const changedRows: ConsoleSyncChange['changedRows'] = [];
    const removedRows: ConsoleSyncChange['removedRows'] = [];
    const changedDetails = new Set<string>();
    for (const detail of source.details) {
      const previous = previousDetails.get(detail.projectItemId);
      if (
        previous === undefined ||
        JSON.stringify(previous.detail) !== JSON.stringify(detail.detail)
      ) {
        changedDetails.add(detail.projectItemId);
      }
    }
    const removedDetails = [...previousDetails.keys()].filter(
      (projectItemId) =>
        !source.details.some(
          (detail) => detail.projectItemId === projectItemId,
        ),
    );
    source.details = source.details.map((detail) =>
      changedDetails.has(detail.projectItemId)
        ? { ...detail, revision }
        : detail,
    );
    for (const [tab, rows] of Object.entries(source.snapshot)) {
      const oldValue = oldSnapshot[tab];
      const oldRows: unknown[] = Array.isArray(oldValue) ? oldValue : [];
      const newValue: unknown = rows;
      if (!Array.isArray(newValue)) {
        if (JSON.stringify(oldValue) !== JSON.stringify(newValue)) {
          changedRows.push({
            tab,
            itemId: '__document__',
            rowRevision: revision,
            row: newValue,
          });
        }
        continue;
      }
      const oldById = new Map(oldRows.map((row) => [rowId(row), row]));
      for (const row of newValue) {
        const id = rowId(row);
        if (
          id !== null &&
          JSON.stringify(oldById.get(id)) !== JSON.stringify(row)
        ) {
          changedRows.push({ tab, itemId: id, rowRevision: revision, row });
        }
      }
      for (const old of oldRows) {
        const id = rowId(old);
        if (id !== null && !newValue.some((row) => rowId(row) === id)) {
          removedRows.push({ tab, itemId: id });
        }
      }
    }
    current = {
      revision,
      fingerprint,
      snapshot: source.snapshot,
      details: source.details,
    };
    changes = [
      ...changes,
      { revision, changedRows, removedRows, removedDetails },
    ].slice(-200);
    revisionStore.set(pjcode, { current, changes });
  }
  if (current === null)
    throw new Error('Console sync source could not be loaded');
  const revision = current.revision;
  if (since !== null && kind === 'lists') {
    const earliestRevision = changes[0]?.revision ?? revision;
    if (since <= 0 || since > revision || since < earliestRevision - 1)
      return {
        response: okJson({ revision, resetRequired: true }),
        oversized: false,
      };
    const changedRows = changes
      .filter((change) => change.revision > since)
      .flatMap((change) => change.changedRows);
    const removedRows = changes
      .filter((change) => change.revision > since)
      .flatMap((change) => change.removedRows);
    const changedTabs = changedRows
      .filter((change) => change.itemId === '__document__')
      .map((change) => ({ tab: change.tab, document: change.row }));
    return {
      response: okJson({
        revision,
        resetRequired: false,
        ...(changedRows.some((change) => change.itemId !== '__document__')
          ? {
              changedRows: changedRows.filter(
                (change) => change.itemId !== '__document__',
              ),
            }
          : {}),
        ...(changedRows.some((change) => change.itemId !== '__document__')
          ? { removedRows }
          : {}),
        ...(changedTabs.length > 0 ? { changedTabs } : {}),
      }),
      oversized: false,
    };
  }
  if (kind === 'lists')
    return {
      response: okJson({ revision, tabs: current.snapshot }),
      oversized: false,
    };
  const availableDetails =
    since === null
      ? current.details
      : current.details.filter((detail) => detail.revision > since);
  const removedDetails =
    since === null
      ? []
      : changes
          .filter((change) => change.revision > since)
          .flatMap((change) => change.removedDetails);
  const cursorIndex =
    cursor === null
      ? -1
      : availableDetails.findIndex((detail) => detail.projectItemId === cursor);
  if (cursor !== null && cursorIndex === -1) {
    return {
      response: okJson({ revision, resetRequired: true }),
      oversized: false,
    };
  }
  const start = cursorIndex + 1;
  const selected: typeof current.details = [];
  let oversized = false;
  for (const detail of availableDetails.slice(
    start,
    start + Math.max(1, limit),
  )) {
    if (
      Buffer.byteLength(
        JSON.stringify({ revision, details: [detail], nextCursor: null }),
      ) >
      200 * 1024
    ) {
      selected.length = 0;
      selected.push(detail);
      oversized = true;
      break;
    }
    const candidate = [...selected, detail];
    if (
      Buffer.byteLength(
        JSON.stringify({ revision, details: candidate, nextCursor: null }),
      ) >
      200 * 1024
    ) {
      if (selected.length === 0) {
        selected.push(detail);
        oversized = true;
      }
      break;
    }
    selected.push(detail);
  }
  const nextCursor =
    start + selected.length < availableDetails.length
      ? (selected.at(-1)?.projectItemId ?? null)
      : null;
  return {
    response: okJson({
      revision,
      details: selected,
      ...(removedDetails.length > 0 ? { removedDetails } : {}),
      nextCursor,
    }),
    oversized,
  };
};

export const buildConsoleDataResponse = (
  consoleDataOutputDir: string,
  route: ConsoleDataRoute,
): ConsoleDataResponse => {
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

const notFoundJson = (): ConsoleDataResponse => ({
  statusCode: 404,
  contentType: 'text/plain; charset=utf-8',
  body: 'Not Found',
});
