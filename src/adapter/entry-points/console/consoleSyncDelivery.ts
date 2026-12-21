import * as fs from 'fs';
import * as path from 'path';
import { readProjectTimer } from './consoleProjectTimerStore';
import { CONSOLE_LIST_TAB_NAMES } from './consoleTabNames';

export const CONSOLE_SYNC_PAGE_BYTE_BUDGET = 200 * 1024;
export const CONSOLE_SYNC_DEFAULT_PAGE_LIMIT = 100;
export const CONSOLE_SYNC_MAX_PAGE_LIMIT = 500;
const CHANGE_HISTORY_LIMIT = 200;

export type ConsoleSyncResult =
  | { kind: 'ok'; body: unknown; oversized: boolean }
  | { kind: 'invalid'; message: string };

type ConsoleSyncTabDelta = {
  document?: Record<string, unknown>;
  documentRows?: Record<
    string,
    { upserts: Array<{ id: string; row: unknown }>; removed: string[] }
  >;
  documentRemoved?: string[];
  order?: string[];
  upserts: Array<{ id: string; row: unknown }>;
};

type ConsoleSyncTabState = {
  documentJson: string;
  document: Record<string, unknown>;
  hasItems: boolean;
  order: string[];
  rowJson: Map<string, string>;
  rows: Map<string, unknown>;
};

type ListChangeRecord = {
  revision: number;
  tabs: Record<string, ConsoleSyncTabDelta>;
  removedTabs: string[];
};

type PersistedListState = {
  revision: number;
  baseRevision: number;
  tabs: Array<{
    tab: string;
    document: Record<string, unknown>;
    hasItems: boolean;
    order: string[];
    rows: Array<[string, unknown]>;
  }>;
  history: ListChangeRecord[];
};

type PersistedState = {
  revision: number;
  projects: Record<string, PersistedListState>;
};

type ListStreamState = {
  revision: number;
  baseRevision: number;
  tabs: Map<string, ConsoleSyncTabState>;
  history: ListChangeRecord[];
};

type DetailEntry = { revision: number; json: string; detail: object };

type DetailChangeRecord = { revision: number; removedIds: string[] };

type DetailStreamState = {
  revision: number;
  baseRevision: number;
  details: Map<string, DetailEntry>;
  history: DetailChangeRecord[];
};

type CachedJsonFile = { value: unknown; json: string };

type FileCache = Map<
  string,
  { mtimeMs: number; size: number; file: CachedJsonFile }
>;

type ProjectSyncState = {
  listFiles: FileCache;
  detailFiles: FileCache;
  lists: ListStreamState | null;
  details: DetailStreamState | null;
};

export type ConsoleSyncService = {
  readLists: (
    dataDirectory: string,
    pjcode: string,
    since: number | null,
  ) => ConsoleSyncResult;
  readDetails: (
    dataDirectory: string,
    pjcode: string,
    since: number | null,
    offset: number,
    limit: number,
  ) => ConsoleSyncResult;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const isPersistedState = (value: unknown): value is PersistedState =>
  isRecord(value) &&
  typeof value.revision === 'number' &&
  isRecord(value.projects);

const readJsonCached = (cache: FileCache, filePath: string): CachedJsonFile => {
  const stat = fs.statSync(filePath);
  const hit = cache.get(filePath);
  if (
    hit !== undefined &&
    hit.mtimeMs === stat.mtimeMs &&
    hit.size === stat.size
  )
    return hit.file;
  const json = fs.readFileSync(filePath, 'utf8');
  const parsed: unknown = JSON.parse(json);
  const file: CachedJsonFile = { value: parsed, json };
  cache.set(filePath, { mtimeMs: stat.mtimeMs, size: stat.size, file });
  return file;
};

const rowIdentities = (rows: unknown[]): string[] => {
  const seen = new Map<string, number>();
  return rows.map((row) => {
    const base =
      isRecord(row) && typeof (row.itemId ?? row.projectItemId) === 'string'
        ? String(row.itemId ?? row.projectItemId)
        : `json:${JSON.stringify(row)}`;
    const count = seen.get(base) ?? 0;
    seen.set(base, count + 1);
    return count === 0 ? base : `${base}#${count}`;
  });
};

const readListTabs = (
  state: ProjectSyncState,
  dataDirectory: string,
  pjcode: string,
): Map<string, ConsoleSyncTabState> => {
  const projectDirectory = path.join(dataDirectory, pjcode);
  const timer = readProjectTimer(dataDirectory, pjcode);
  const tabs = new Map<string, ConsoleSyncTabState>();
  for (const tab of CONSOLE_LIST_TAB_NAMES) {
    const filePath = path.join(projectDirectory, tab, 'list.json');
    if (!fs.existsSync(filePath)) continue;
    const { value } = readJsonCached(state.listFiles, filePath);
    if (!isRecord(value)) {
      throw new Error(`Malformed console list source: ${tab}`);
    }
    const { items, ...rest } = value;
    const document: Record<string, unknown> =
      timer === null
        ? rest
        : {
            ...rest,
            timerEndsAt: new Date(
              new Date(timer.startedAt).getTime() +
                timer.durationSeconds * 1000,
            ).toISOString(),
            timerTotalSeconds: timer.durationSeconds,
          };
    const hasItems = Array.isArray(items);
    const rows: unknown[] = Array.isArray(items) ? items : [];
    const ids = rowIdentities(rows);
    const rowMap = new Map<string, unknown>();
    const rowJson = new Map<string, string>();
    ids.forEach((id, index) => {
      rowMap.set(id, rows[index]);
      rowJson.set(id, JSON.stringify(rows[index]));
    });
    tabs.set(tab, {
      documentJson: JSON.stringify(document),
      document,
      hasItems,
      order: hasItems ? ids : [],
      rowJson,
      rows: rowMap,
    });
  }
  if (tabs.size === 0) {
    throw new Error(`Missing list source for project ${pjcode}`);
  }
  return tabs;
};

const diffListTabs = (
  previous: Map<string, ConsoleSyncTabState>,
  next: Map<string, ConsoleSyncTabState>,
): { tabs: Record<string, ConsoleSyncTabDelta>; removedTabs: string[] } => {
  const tabs: Record<string, ConsoleSyncTabDelta> = {};
  for (const [tab, nextTab] of next) {
    const before = previous.get(tab);
    const documentChanges: Record<string, unknown> = {};
    const documentRemoved: string[] = [];
    const documentRows: Record<
      string,
      { upserts: Array<{ id: string; row: unknown }>; removed: string[] }
    > = {};
    if (before === undefined) {
      Object.assign(documentChanges, nextTab.document);
    } else {
      for (const [key, value] of Object.entries(nextTab.document)) {
        if (JSON.stringify(before.document[key]) !== JSON.stringify(value)) {
          if (Array.isArray(value)) {
            const stableRows = value.filter(isRecord).map((row) => {
              const id = row.storyOptionId ?? row.id ?? row.projectItemId;
              return typeof id === 'string' ? { id, row } : null;
            });
            const identifiedRows = stableRows.filter(
              (entry): entry is { id: string; row: Record<string, unknown> } =>
                entry !== null,
            );
            if (
              identifiedRows.length === value.length &&
              identifiedRows.length > 0
            ) {
              const previousRows = Array.isArray(before.document[key])
                ? before.document[key].filter(isRecord)
                : [];
              const previousById = new Map(
                previousRows.map((row) => [
                  String(row.storyOptionId ?? row.id ?? row.projectItemId),
                  row,
                ]),
              );
              const upserts = identifiedRows.filter(
                (entry) =>
                  JSON.stringify(previousById.get(entry.id)) !==
                  JSON.stringify(entry.row),
              );
              const removed = [...previousById.keys()].filter(
                (id) => !identifiedRows.some((entry) => entry.id === id),
              );
              documentRows[key] = { upserts, removed };
            } else documentChanges[key] = value;
          } else if (isRecord(value) && isRecord(before.document[key])) {
            const previousObject = before.document[key];
            const objectRows = Object.entries(value).filter(([, row]) =>
              isRecord(row),
            );
            if (
              objectRows.length === Object.keys(value).length &&
              objectRows.length > 0
            ) {
              const upserts = objectRows
                .filter(
                  ([id, row]) =>
                    JSON.stringify(previousObject[id]) !== JSON.stringify(row),
                )
                .map(([id, row]) => ({ id, row }));
              const removed = Object.keys(previousObject).filter(
                (id) => !(id in value),
              );
              documentRows[key] = { upserts, removed };
            } else documentChanges[key] = value;
          } else documentChanges[key] = value;
        }
      }
      for (const key of Object.keys(before.document)) {
        if (!(key in nextTab.document)) documentRemoved.push(key);
      }
    }
    const documentChanged =
      before === undefined ||
      Object.keys(documentChanges).length > 0 ||
      Object.keys(documentRows).length > 0 ||
      documentRemoved.length > 0 ||
      before.hasItems !== nextTab.hasItems;
    const orderChanged =
      before === undefined ||
      before.order.length !== nextTab.order.length ||
      before.order.some((id, index) => id !== nextTab.order[index]);
    const upserts: Array<{ id: string; row: unknown }> = [];
    for (const [id, json] of nextTab.rowJson) {
      if (before?.rowJson.get(id) !== json) {
        upserts.push({ id, row: nextTab.rows.get(id) });
      }
    }
    if (!documentChanged && !orderChanged && upserts.length === 0) continue;
    tabs[tab] = {
      ...(Object.keys(documentChanges).length > 0
        ? { document: documentChanges }
        : {}),
      ...(Object.keys(documentRows).length > 0 ? { documentRows } : {}),
      ...(documentRemoved.length > 0 ? { documentRemoved } : {}),
      ...(nextTab.hasItems && (orderChanged || before?.hasItems !== true)
        ? { order: nextTab.order }
        : {}),
      upserts,
    };
  }
  const removedTabs = [...previous.keys()].filter((tab) => !next.has(tab));
  return { tabs, removedTabs };
};

const mergeListHistory = (
  records: ListChangeRecord[],
  state: ListStreamState,
): {
  tabs: Record<string, ConsoleSyncTabDelta>;
  removedTabs: string[];
} => {
  const merged = new Map<
    string,
    {
      document?: Record<string, unknown>;
      documentRows: Record<
        string,
        { upserts: Map<string, unknown>; removed: Set<string> }
      >;
      documentRemoved: Set<string>;
      order?: string[];
      upserts: Map<string, unknown>;
    }
  >();
  const removedTabs = new Set<string>();
  for (const record of records) {
    for (const tab of record.removedTabs) {
      merged.delete(tab);
      removedTabs.add(tab);
    }
    for (const [tab, change] of Object.entries(record.tabs)) {
      removedTabs.delete(tab);
      const entry = merged.get(tab) ?? {
        upserts: new Map<string, unknown>(),
        documentRows: {},
        documentRemoved: new Set<string>(),
      };
      if (change.document !== undefined) entry.document = change.document;
      for (const key of change.documentRemoved ?? []) {
        entry.documentRemoved.add(key);
        delete entry.documentRows[key];
      }
      for (const [key, rows] of Object.entries(change.documentRows ?? {})) {
        entry.documentRemoved.delete(key);
        const current = entry.documentRows[key] ?? {
          upserts: new Map<string, unknown>(),
          removed: new Set<string>(),
        };
        for (const id of rows.removed) {
          current.removed.add(id);
          current.upserts.delete(id);
        }
        for (const row of rows.upserts) {
          current.removed.delete(row.id);
          current.upserts.set(row.id, row.row);
        }
        entry.documentRows[key] = current;
      }
      if (change.order !== undefined) entry.order = change.order;
      for (const { id, row } of change.upserts) entry.upserts.set(id, row);
      merged.set(tab, entry);
    }
  }
  const tabs: Record<string, ConsoleSyncTabDelta> = {};
  for (const [tab, entry] of merged) {
    const current = state.tabs.get(tab);
    const finalOrder = entry.order ?? current?.order;
    const finalIds = new Set(finalOrder ?? []);
    tabs[tab] = {
      ...(entry.document !== undefined ? { document: entry.document } : {}),
      ...(Object.keys(entry.documentRows).length > 0
        ? {
            documentRows: Object.fromEntries(
              Object.entries(entry.documentRows).map(([key, rows]) => [
                key,
                {
                  upserts: [...rows.upserts].map(([id, row]) => ({ id, row })),
                  removed: [...rows.removed],
                },
              ]),
            ),
          }
        : {}),
      ...(entry.documentRemoved.size > 0
        ? { documentRemoved: [...entry.documentRemoved] }
        : {}),
      ...(entry.order !== undefined ? { order: entry.order } : {}),
      upserts: [...entry.upserts]
        .filter(([id]) => finalIds.has(id))
        .map(([id, row]) => ({ id, row })),
    };
  }
  return { tabs, removedTabs: [...removedTabs] };
};

const listFullBody = (state: ListStreamState): unknown => {
  const tabs: Record<string, ConsoleSyncTabDelta> = {};
  for (const [tab, tabState] of state.tabs) {
    tabs[tab] = {
      document: tabState.document,
      ...(tabState.hasItems ? { order: tabState.order } : {}),
      upserts: tabState.order.map((id) => ({
        id,
        row: tabState.rows.get(id),
      })),
    };
  }
  return { revision: state.revision, mode: 'full', tabs, removedTabs: [] };
};

const serializeListState = (state: ListStreamState): PersistedListState => ({
  revision: state.revision,
  baseRevision: state.baseRevision,
  tabs: [...state.tabs].map(([tab, value]) => ({
    tab,
    document: value.document,
    hasItems: value.hasItems,
    order: value.order,
    rows: [...value.rows],
  })),
  history: state.history,
});

const deserializeListState = (value: PersistedListState): ListStreamState => ({
  revision: value.revision,
  baseRevision: value.baseRevision,
  tabs: new Map(
    value.tabs.map((tab) => {
      const rows = new Map(tab.rows);
      return [
        tab.tab,
        {
          document: tab.document,
          documentJson: JSON.stringify(tab.document),
          hasItems: tab.hasItems,
          order: tab.order,
          rows,
          rowJson: new Map(
            [...rows].map(([id, row]) => [id, JSON.stringify(row)]),
          ),
        },
      ];
    }),
  ),
  history: value.history,
});

const detailSortKey = (entries: Array<[string, DetailEntry]>) =>
  entries.sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));

const readDetailEntries = (
  state: ProjectSyncState,
  dataDirectory: string,
  pjcode: string,
): Map<string, { json: string; detail: object }> => {
  const projectDirectory = path.join(dataDirectory, pjcode);
  const found = new Map<string, { json: string; detail: object }>();
  for (const tab of CONSOLE_LIST_TAB_NAMES) {
    const detailDirectory = path.join(projectDirectory, tab, 'detail');
    if (!fs.existsSync(detailDirectory)) continue;
    for (const name of fs.readdirSync(detailDirectory).sort()) {
      if (!name.endsWith('.json')) continue;
      const detailPath = path.join(detailDirectory, name);
      const { value, json } = readJsonCached(state.detailFiles, detailPath);
      if (!isRecord(value)) {
        throw new Error(`Malformed detail source: ${tab}/${name}`);
      }
      const projectItemId =
        typeof value.projectItemId === 'string'
          ? value.projectItemId
          : name.slice(0, -'.json'.length);
      found.set(projectItemId, { json, detail: value });
    }
  }
  return found;
};

const refreshDetailState = (
  current: DetailStreamState | null,
  counter: () => number,
  entries: Map<string, { json: string; detail: object }>,
): DetailStreamState => {
  if (current === null) {
    const revision = counter();
    const details = new Map<string, DetailEntry>();
    for (const [id, entry] of entries) {
      details.set(id, { revision, ...entry });
    }
    return { revision, baseRevision: revision, details, history: [] };
  }
  const changed = [...entries].filter(
    ([id, entry]) => current.details.get(id)?.json !== entry.json,
  );
  const removedIds = [...current.details.keys()].filter(
    (id) => !entries.has(id),
  );
  if (changed.length === 0 && removedIds.length === 0) return current;
  const revision = counter();
  const details = new Map(current.details);
  for (const id of removedIds) details.delete(id);
  for (const [id, entry] of changed) {
    details.set(id, { revision, ...entry });
  }
  const history = [...current.history, { revision, removedIds }];
  const trimmed = history.length > CHANGE_HISTORY_LIMIT;
  const kept = trimmed ? history.slice(-CHANGE_HISTORY_LIMIT) : history;
  return {
    revision,
    baseRevision: trimmed
      ? (history[history.length - CHANGE_HISTORY_LIMIT - 1]?.revision ??
        current.baseRevision)
      : current.baseRevision,
    details,
    history: kept,
  };
};

const pageDetails = (
  details: Array<[string, DetailEntry]>,
  offset: number,
  limit: number,
): {
  selected: Array<[string, DetailEntry]>;
  oversized: boolean;
  more: boolean;
} => {
  const selected: Array<[string, DetailEntry]> = [];
  let bytes = 1024;
  let oversized = false;
  let index = offset;
  while (index < details.length && selected.length < limit) {
    const entry = details[index];
    if (entry === undefined) break;
    const size = Buffer.byteLength(entry[1].json) + 96;
    if (selected.length > 0 && bytes + size > CONSOLE_SYNC_PAGE_BYTE_BUDGET) {
      break;
    }
    if (selected.length === 0 && size > CONSOLE_SYNC_PAGE_BYTE_BUDGET) {
      oversized = true;
    }
    selected.push(entry);
    bytes += size;
    index += 1;
  }
  return { selected, oversized, more: index < details.length };
};

const parseNonNegativeInteger = (value: number): boolean =>
  Number.isSafeInteger(value) && value >= 0;

export const createConsoleSyncService = (
  seedRevision: number = Date.now(),
  stateDirectory: string | null = null,
): ConsoleSyncService => {
  const statePath =
    stateDirectory === null ? null : path.join(stateDirectory, 'state.json');
  let persisted: PersistedState | null = null;
  if (statePath !== null) {
    try {
      const parsed: unknown = JSON.parse(fs.readFileSync(statePath, 'utf8'));
      persisted = isPersistedState(parsed) ? parsed : null;
    } catch {
      persisted = null;
    }
  }
  let lastRevision = Math.max(
    seedRevision,
    persisted?.revision ?? seedRevision,
  );
  const nextRevision = (): number => {
    lastRevision += 1;
    return lastRevision;
  };
  const projects = new Map<string, ProjectSyncState>();
  const persist = (): void => {
    if (statePath === null) return;
    if (stateDirectory === null) return;
    const serialized: PersistedState = {
      revision: lastRevision,
      projects: Object.fromEntries(
        [...projects].flatMap(([key, project]) =>
          project.lists === null
            ? []
            : [[key, serializeListState(project.lists)]],
        ),
      ),
    };
    fs.mkdirSync(stateDirectory, { recursive: true });
    const temporaryPath = `${statePath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(temporaryPath, JSON.stringify(serialized));
    fs.renameSync(temporaryPath, statePath);
  };
  const stateFor = (
    dataDirectory: string,
    pjcode: string,
  ): ProjectSyncState => {
    const key = `${dataDirectory}\u0000${pjcode}`;
    const existing = projects.get(key);
    if (existing !== undefined) return existing;
    const created: ProjectSyncState = {
      listFiles: new Map(),
      detailFiles: new Map(),
      lists: null,
      details: null,
    };
    const saved = persisted?.projects[key];
    if (saved !== undefined) created.lists = deserializeListState(saved);
    projects.set(key, created);
    return created;
  };

  const refreshLists = (
    state: ProjectSyncState,
    dataDirectory: string,
    pjcode: string,
  ): ListStreamState => {
    const tabs = readListTabs(state, dataDirectory, pjcode);
    if (state.lists === null) {
      const revision = nextRevision();
      state.lists = {
        revision,
        baseRevision: revision,
        tabs,
        history: [],
      };
      persist();
      return state.lists;
    }
    const diff = diffListTabs(state.lists.tabs, tabs);
    if (Object.keys(diff.tabs).length === 0 && diff.removedTabs.length === 0) {
      state.lists = { ...state.lists, tabs };
      return state.lists;
    }
    const revision = nextRevision();
    const history = [
      ...state.lists.history,
      { revision, tabs: diff.tabs, removedTabs: diff.removedTabs },
    ];
    const trimmed = history.length > CHANGE_HISTORY_LIMIT;
    state.lists = {
      revision,
      baseRevision: trimmed
        ? (history[history.length - CHANGE_HISTORY_LIMIT - 1]?.revision ??
          state.lists.baseRevision)
        : state.lists.baseRevision,
      tabs,
      history: trimmed ? history.slice(-CHANGE_HISTORY_LIMIT) : history,
    };
    persist();
    return state.lists;
  };

  return {
    readLists: (dataDirectory, pjcode, since) => {
      if (since !== null && !parseNonNegativeInteger(since)) {
        return {
          kind: 'invalid',
          message: 'since must be a non-negative integer',
        };
      }
      try {
        const state = stateFor(dataDirectory, pjcode);
        const lists = refreshLists(state, dataDirectory, pjcode);
        if (
          since === null ||
          since < lists.baseRevision ||
          since > lists.revision
        ) {
          return {
            kind: 'ok',
            body: listFullBody(lists),
            oversized: false,
          };
        }
        const records = lists.history.filter(
          (record) => record.revision > since,
        );
        const merged = mergeListHistory(records, lists);
        return {
          kind: 'ok',
          body: {
            revision: lists.revision,
            mode: 'delta',
            tabs: merged.tabs,
            removedTabs: merged.removedTabs,
          },
          oversized: false,
        };
      } catch (error) {
        console.error('Console list sync source failed', error);
        throw error;
      }
    },
    readDetails: (dataDirectory, pjcode, since, offset, limit) => {
      if (
        (since !== null && !parseNonNegativeInteger(since)) ||
        !parseNonNegativeInteger(offset) ||
        !Number.isSafeInteger(limit) ||
        limit < 1 ||
        limit > CONSOLE_SYNC_MAX_PAGE_LIMIT
      ) {
        return {
          kind: 'invalid',
          message: 'since, offset and limit must be valid integers',
        };
      }
      const state = stateFor(dataDirectory, pjcode);
      const entries = readDetailEntries(state, dataDirectory, pjcode);
      state.details = refreshDetailState(state.details, nextRevision, entries);
      const details = state.details;
      if (
        since !== null &&
        (since < details.baseRevision || since > details.revision)
      ) {
        return {
          kind: 'ok',
          body: {
            revision: details.revision,
            mode: 'reset',
            details: [],
            removedDetails: [],
            nextOffset: null,
          },
          oversized: false,
        };
      }
      const candidates = detailSortKey(
        [...details.details].filter(
          ([, entry]) => since === null || entry.revision > since,
        ),
      );
      const page = pageDetails(candidates, offset, limit);
      const removedDetails =
        since === null || offset !== 0
          ? []
          : details.history
              .filter((record) => record.revision > since)
              .flatMap((record) => record.removedIds);
      return {
        kind: 'ok',
        body: {
          revision: details.revision,
          mode: since === null ? 'full' : 'delta',
          details: page.selected.map(([id, entry]) => ({
            projectItemId: id,
            revision: entry.revision,
            detail: entry.detail,
          })),
          removedDetails,
          nextOffset: page.more ? offset + page.selected.length : null,
        },
        oversized: page.oversized,
      };
    },
  };
};
