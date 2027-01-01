import * as crypto from 'crypto';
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
  documentPatch?: ValuePatch;
  order?: string[];
  upserts: Array<{ id: string; row: unknown }>;
};

type ValuePatch =
  | { kind: 'set'; value: unknown }
  | { kind: 'object'; changes: Record<string, ValuePatch>; removed: string[] }
  | {
      kind: 'array';
      key?: ArrayIdentityKey;
      upserts: Array<{ id: string; patch: ValuePatch }>;
      removed: string[];
      order?: string[];
    };

type ArrayIdentityKey = 'projectItemId' | 'storyOptionId' | 'id';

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

type PersistedDetailState = {
  revision: number;
  baseRevision: number;
  details: Array<[string, PersistedDetailEntry]>;
  history: DetailChangeRecord[];
};

type PersistedProjectState = {
  lists?: PersistedListState;
  details?: PersistedDetailState;
};

type PersistedState = {
  revision: number;
  projects: Record<string, PersistedProjectState>;
};

type ListStreamState = {
  revision: number;
  baseRevision: number;
  tabs: Map<string, ConsoleSyncTabState>;
  history: ListChangeRecord[];
};

type DetailEntry = {
  revision: number;
  hash: string;
  size: number;
  file: string;
  signature: string;
};

type PersistedDetailEntry =
  | {
      revision: number;
      hash: string;
      size: number;
      file: string;
      signature: string;
    }
  | { revision: number; json: string };

type DetailChangeRecord = { revision: number; removedIds: string[] };

type DetailStreamState = {
  revision: number;
  baseRevision: number;
  details: Map<string, DetailEntry>;
  history: DetailChangeRecord[];
};

type CachedJsonFile = { value: unknown; json: string };

type FileCache = Map<string, { file: CachedJsonFile }>;

type ProjectSyncState = {
  listFiles: FileCache;
  lists: ListStreamState | null;
  details: DetailStreamState | null;
  detailStateNeedsReset: boolean;
};

export type ConsoleSyncService = {
  flush: () => Promise<void>;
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
  ) => Promise<ConsoleSyncResult>;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const isNotFoundError = (value: unknown): boolean =>
  isRecord(value) && value.code === 'ENOENT';

const isPersistedDetailEntry = (
  value: unknown,
): value is PersistedDetailEntry =>
  isRecord(value) &&
  typeof value.revision === 'number' &&
  (typeof value.json === 'string' ||
    (typeof value.hash === 'string' &&
      typeof value.size === 'number' &&
      typeof value.file === 'string' &&
      typeof value.signature === 'string'));

const isPersistedDetailState = (
  value: unknown,
): value is PersistedDetailState =>
  isRecord(value) &&
  typeof value.revision === 'number' &&
  typeof value.baseRevision === 'number' &&
  Array.isArray(value.details) &&
  value.details.every(
    (entry) =>
      Array.isArray(entry) &&
      entry.length === 2 &&
      typeof entry[0] === 'string' &&
      isPersistedDetailEntry(entry[1]),
  ) &&
  Array.isArray(value.history) &&
  value.history.length <= CHANGE_HISTORY_LIMIT &&
  value.history.every(
    (record) =>
      isRecord(record) &&
      typeof record.revision === 'number' &&
      Array.isArray(record.removedIds) &&
      record.removedIds.every((id) => typeof id === 'string'),
  );

const isPersistedListState = (value: unknown): value is PersistedListState =>
  isRecord(value) &&
  typeof value.revision === 'number' &&
  typeof value.baseRevision === 'number' &&
  Array.isArray(value.tabs) &&
  value.tabs.every(
    (tab) =>
      isRecord(tab) &&
      typeof tab.tab === 'string' &&
      isRecord(tab.document) &&
      typeof tab.hasItems === 'boolean' &&
      Array.isArray(tab.order) &&
      tab.order.every((id) => typeof id === 'string') &&
      Array.isArray(tab.rows) &&
      tab.rows.every(
        (row) =>
          Array.isArray(row) && row.length === 2 && typeof row[0] === 'string',
      ),
  ) &&
  Array.isArray(value.history) &&
  value.history.length <= CHANGE_HISTORY_LIMIT &&
  value.history.every(
    (record) =>
      isRecord(record) &&
      typeof record.revision === 'number' &&
      isRecord(record.tabs) &&
      Array.isArray(record.removedTabs) &&
      record.removedTabs.every((tab) => typeof tab === 'string'),
  );

const isPersistedState = (value: unknown): value is PersistedState => {
  if (
    !isRecord(value) ||
    typeof value.revision !== 'number' ||
    !isRecord(value.projects)
  )
    return false;
  return Object.values(value.projects).every(
    (project) =>
      (isPersistedListState(project) ||
        (isRecord(project) &&
          (project.lists === undefined ||
            isPersistedListState(project.lists)) &&
          (project.details === undefined ||
            isPersistedDetailState(project.details)))) &&
      (isPersistedListState(project) ||
        (isRecord(project) &&
          (project.lists !== undefined || project.details !== undefined))),
  );
};

const pendingPersistedStates = new Map<string, PersistedState>();

const readJsonCached = (cache: FileCache, filePath: string): CachedJsonFile => {
  const hit = cache.get(filePath);
  const json = fs.readFileSync(filePath, 'utf8');
  let file: CachedJsonFile;
  if (hit !== undefined && hit.file.json === json) {
    file = hit.file;
  } else {
    const parsed: unknown = JSON.parse(json);
    file = { value: parsed, json };
  }
  cache.set(filePath, { file });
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

const stableId = (value: unknown): string | null => {
  if (!isRecord(value)) return null;
  const id = value.storyOptionId ?? value.projectItemId ?? value.id;
  return typeof id === 'string' ? id : null;
};

const arrayIdentityKey = (
  previous: unknown,
  next: unknown,
): ArrayIdentityKey | null => {
  if (!Array.isArray(previous) || !Array.isArray(next)) return null;
  const candidates: ArrayIdentityKey[] = [
    'projectItemId',
    'storyOptionId',
    'id',
  ];
  for (const key of candidates) {
    const previousIds = previous.map((row) =>
      isRecord(row) && typeof row[key] === 'string' ? row[key] : null,
    );
    const nextIds = next.map((row) =>
      isRecord(row) && typeof row[key] === 'string' ? row[key] : null,
    );
    if (
      previousIds.every((id): id is string => id !== null) &&
      nextIds.every((id): id is string => id !== null) &&
      new Set(previousIds).size === previousIds.length &&
      new Set(nextIds).size === nextIds.length
    ) {
      return key;
    }
  }
  return null;
};

const arrayId = (value: unknown, key: ArrayIdentityKey): string | null =>
  isRecord(value) && typeof value[key] === 'string' ? value[key] : null;

const arrayIds = (value: unknown[], key: ArrayIdentityKey): string[] =>
  value.map((row) => {
    const id = arrayId(row, key);
    if (id === null) throw new Error('Array identity is missing');
    return id;
  });

const valuesEqual = (left: unknown, right: unknown): boolean => {
  if (left === right) return true;
  if (Array.isArray(left) && Array.isArray(right)) {
    return (
      left.length === right.length &&
      left.every((value, index) => valuesEqual(value, right[index]))
    );
  }
  if (isRecord(left) && isRecord(right)) {
    const leftKeys = Object.keys(left);
    const rightKeys = Object.keys(right);
    return (
      leftKeys.length === rightKeys.length &&
      leftKeys.every((key) => valuesEqual(left[key], right[key]))
    );
  }
  return false;
};

const diffValue = (
  previous: unknown,
  next: unknown,
): ValuePatch | undefined => {
  if (valuesEqual(previous, next)) return undefined;
  if (isRecord(previous) && isRecord(next)) {
    const changes: Record<string, ValuePatch> = {};
    for (const [key, value] of Object.entries(next)) {
      const patch = diffValue(previous[key], value);
      if (patch !== undefined) changes[key] = patch;
    }
    return {
      kind: 'object',
      changes,
      removed: Object.keys(previous).filter((key) => !(key in next)),
    };
  }
  const key = arrayIdentityKey(previous, next);
  if (key !== null && Array.isArray(previous) && Array.isArray(next)) {
    const previousIds = arrayIds(previous, key);
    const nextIds = arrayIds(next, key);
    const previousById = new Map<string, unknown>();
    for (const row of previous) {
      const id = arrayId(row, key);
      if (id !== null) previousById.set(id, row);
    }
    const upserts: Array<{ id: string; patch: ValuePatch }> = [];
    for (const row of next) {
      const id = arrayId(row, key);
      if (id === null) continue;
      const patch = diffValue(previousById.get(id), row);
      if (patch !== undefined) upserts.push({ id, patch });
    }
    const removed = previousIds.filter((id) => !nextIds.includes(id));
    const order =
      JSON.stringify(previousIds) === JSON.stringify(nextIds)
        ? undefined
        : nextIds;
    return {
      kind: 'array',
      key,
      upserts,
      removed,
      ...(order ? { order } : {}),
    };
  }
  return { kind: 'set', value: next };
};

const mergeValuePatches = (
  first: ValuePatch,
  second: ValuePatch,
): ValuePatch => {
  if (second.kind === 'set') return second;
  if (first.kind === 'set') {
    const applied = applyValuePatch(first.value, second);
    return { kind: 'set', value: applied };
  }
  if (first.kind !== second.kind) return second;
  if (first.kind === 'object' && second.kind === 'object') {
    const changes: Record<string, ValuePatch> = { ...first.changes };
    const removed = new Set(first.removed);
    for (const key of second.removed) {
      delete changes[key];
      removed.add(key);
    }
    for (const [key, patch] of Object.entries(second.changes)) {
      const previous = changes[key];
      changes[key] =
        previous === undefined ? patch : mergeValuePatches(previous, patch);
      removed.delete(key);
    }
    return { kind: 'object', changes, removed: [...removed] };
  }
  if (first.kind === 'array' && second.kind === 'array') {
    const upserts = new Map(
      first.upserts.map((entry) => [entry.id, entry.patch]),
    );
    const removed = new Set(first.removed);
    for (const id of second.removed) {
      upserts.delete(id);
      removed.add(id);
    }
    for (const entry of second.upserts) {
      const previous = upserts.get(entry.id);
      upserts.set(
        entry.id,
        previous === undefined
          ? entry.patch
          : mergeValuePatches(previous, entry.patch),
      );
      removed.delete(entry.id);
    }
    return {
      kind: 'array',
      ...(second.key !== undefined
        ? { key: second.key }
        : first.key !== undefined
          ? { key: first.key }
          : {}),
      upserts: [...upserts].map(([id, patch]) => ({ id, patch })),
      removed: [...removed],
      ...(second.order !== undefined
        ? { order: second.order }
        : first.order !== undefined
          ? { order: first.order }
          : {}),
    };
  }
  return second;
};

const applyValuePatch = (value: unknown, patch: ValuePatch): unknown => {
  if (patch.kind === 'set') return patch.value;
  if (patch.kind === 'object') {
    const result = isRecord(value) ? { ...value } : {};
    for (const key of patch.removed) delete result[key];
    for (const [key, child] of Object.entries(patch.changes)) {
      result[key] = applyValuePatch(result[key], child);
    }
    return result;
  }
  const source = Array.isArray(value) ? value : [];
  const byId = new Map<string, unknown>();
  for (const row of source) {
    const id: string | null =
      patch.key === undefined
        ? stableId(row)
        : isRecord(row) && typeof row[patch.key] === 'string'
          ? String(row[patch.key])
          : null;
    if (id !== null) byId.set(id, row);
  }
  for (const id of patch.removed) byId.delete(id);
  for (const entry of patch.upserts) {
    byId.set(entry.id, applyValuePatch(byId.get(entry.id), entry.patch));
  }
  const order =
    patch.order ?? [...byId.keys()].filter((id): id is string => id !== null);
  return order
    .map((id) => byId.get(id))
    .filter((row): row is unknown => row !== undefined);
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
    let documentPatch: ValuePatch | undefined;
    if (before === undefined) {
      Object.assign(documentChanges, nextTab.document);
    } else {
      const changes: Record<string, ValuePatch> = {};
      for (const [key, value] of Object.entries(nextTab.document)) {
        const patch = diffValue(before.document[key], value);
        if (patch === undefined) continue;
        if (patch.kind === 'set') documentChanges[key] = value;
        else changes[key] = patch;
      }
      const removed = Object.keys(before.document).filter(
        (key) => !(key in nextTab.document),
      );
      if (Object.keys(changes).length > 0 || removed.length > 0) {
        documentPatch = { kind: 'object', changes, removed };
      }
    }
    const documentChanged =
      before === undefined ||
      Object.keys(documentChanges).length > 0 ||
      documentPatch !== undefined ||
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
      ...(documentPatch !== undefined ? { documentPatch } : {}),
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
      documentPatch?: ValuePatch;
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
      };
      if (change.document !== undefined) {
        entry.document = { ...(entry.document ?? {}), ...change.document };
      }
      if (change.documentPatch !== undefined) {
        entry.documentPatch =
          entry.documentPatch === undefined
            ? change.documentPatch
            : mergeValuePatches(entry.documentPatch, change.documentPatch);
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
      ...(entry.documentPatch !== undefined
        ? { documentPatch: entry.documentPatch }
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
  history: state.history.slice(-CHANGE_HISTORY_LIMIT),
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

const hashJson = (json: string): string =>
  crypto.createHash('sha256').update(json).digest('hex');

const serializeDetailState = (
  state: DetailStreamState,
): PersistedDetailState => ({
  revision: state.revision,
  baseRevision: state.baseRevision,
  details: [...state.details].map(([id, entry]) => [
    id,
    {
      revision: entry.revision,
      hash: entry.hash,
      size: entry.size,
      file: entry.file,
      signature: entry.signature,
    },
  ]),
  history: state.history.slice(-CHANGE_HISTORY_LIMIT),
});

const deserializeDetailEntry = (entry: PersistedDetailEntry): DetailEntry =>
  'json' in entry
    ? {
        revision: entry.revision,
        hash: hashJson(entry.json),
        size: Buffer.byteLength(entry.json),
        file: '',
        signature: '',
      }
    : {
        revision: entry.revision,
        hash: entry.hash,
        size: entry.size,
        file: entry.file,
        signature: entry.signature,
      };

const deserializeDetailState = (
  value: PersistedDetailState,
): DetailStreamState => ({
  revision: value.revision,
  baseRevision: value.baseRevision,
  details: new Map(
    value.details.map(([id, entry]): [string, DetailEntry] => [
      id,
      deserializeDetailEntry(entry),
    ]),
  ),
  history: value.history.slice(-CHANGE_HISTORY_LIMIT),
});

const scanDetailFiles = async (
  projectDirectory: string,
): Promise<
  Array<{
    path: string;
    file: string;
    name: string;
    signature: string;
    size: number;
  }>
> => {
  const files: Array<{
    path: string;
    file: string;
    name: string;
    signature: string;
    size: number;
  }> = [];
  for (const tab of CONSOLE_LIST_TAB_NAMES) {
    const detailDirectory = path.join(projectDirectory, tab, 'detail');
    let names: string[];
    try {
      names = (await fs.promises.readdir(detailDirectory)).sort();
    } catch (error) {
      if (isNotFoundError(error)) continue;
      throw error;
    }
    for (const name of names) {
      if (!name.endsWith('.json')) continue;
      const filePath = path.join(detailDirectory, name);
      let stat: fs.Stats;
      try {
        stat = await fs.promises.stat(filePath);
      } catch (error) {
        if (isNotFoundError(error)) continue;
        throw error;
      }
      files.push({
        path: filePath,
        file: path.join(tab, 'detail', name),
        name,
        signature: `${stat.mtimeMs}:${stat.ctimeMs}:${stat.size}`,
        size: stat.size,
      });
    }
  }
  return files;
};

const refreshDetailState = async (
  current: DetailStreamState | null,
  counter: () => number,
  projectDirectory: string,
  bodies: Map<string, object>,
): Promise<DetailStreamState> => {
  const idByFile = new Map<string, string>();
  for (const [id, entry] of current?.details ?? []) {
    if (entry.file !== '') idByFile.set(entry.file, id);
  }
  const kept = new Map<string, DetailEntry>();
  const changed = new Map<string, Omit<DetailEntry, 'revision'>>();
  let metaChanged = false;
  for (const file of await scanDetailFiles(projectDirectory)) {
    const knownId = idByFile.get(file.file);
    const known =
      knownId === undefined ? undefined : current?.details.get(knownId);
    if (
      knownId !== undefined &&
      known !== undefined &&
      known.signature === file.signature &&
      known.size === file.size
    ) {
      kept.set(knownId, known);
      continue;
    }
    const json = await fs.promises.readFile(file.path, 'utf8');
    const value: unknown = JSON.parse(json);
    if (!isRecord(value)) {
      throw new Error(`Malformed detail source: ${file.file}`);
    }
    const id =
      typeof value.projectItemId === 'string'
        ? value.projectItemId
        : file.name.slice(0, -'.json'.length);
    bodies.set(id, value);
    const hash = hashJson(json);
    const previous = current?.details.get(id);
    const meta = {
      hash,
      size: file.size,
      file: file.file,
      signature: file.signature,
    };
    if (previous !== undefined && previous.hash === hash) {
      kept.set(id, { ...previous, ...meta });
      metaChanged = true;
    } else {
      changed.set(id, meta);
    }
  }
  const removedIds = [...(current?.details.keys() ?? [])].filter(
    (id) => !kept.has(id) && !changed.has(id),
  );
  const bumped = current === null || changed.size > 0 || removedIds.length > 0;
  if (current !== null && !bumped && !metaChanged) return current;
  const revision = bumped || current === null ? counter() : current.revision;
  const details = new Map(kept);
  for (const [id, meta] of changed) details.set(id, { ...meta, revision });
  if (current === null) {
    return { revision, baseRevision: revision, details, history: [] };
  }
  if (!bumped) return { ...current, details };
  const history = [...current.history, { revision, removedIds }];
  const trimmed = history.length > CHANGE_HISTORY_LIMIT;
  const keptHistory = trimmed ? history.slice(-CHANGE_HISTORY_LIMIT) : history;
  return {
    revision,
    baseRevision: trimmed
      ? (history[history.length - CHANGE_HISTORY_LIMIT - 1]?.revision ??
        current.baseRevision)
      : current.baseRevision,
    details,
    history: keptHistory,
  };
};

const readDetailBody = async (
  projectDirectory: string,
  entry: DetailEntry,
): Promise<object> => {
  const parsed: unknown = JSON.parse(
    await fs.promises.readFile(path.join(projectDirectory, entry.file), 'utf8'),
  );
  if (!isRecord(parsed)) {
    throw new Error(`Malformed detail source: ${entry.file}`);
  }
  return parsed;
};

const detailSortKey = (entries: Array<[string, DetailEntry]>) =>
  entries.sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));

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
    const size = entry[1].size + 96;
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
  let persistedStateWasInvalid = false;
  if (statePath !== null) {
    try {
      const parsed: unknown = JSON.parse(fs.readFileSync(statePath, 'utf8'));
      if (isPersistedState(parsed)) {
        persisted = parsed;
      } else {
        persistedStateWasInvalid = true;
      }
    } catch (error) {
      if (!isNotFoundError(error)) {
        if (error instanceof SyntaxError) {
          persistedStateWasInvalid = true;
        } else {
          throw error;
        }
      }
      if (persisted === null && !persistedStateWasInvalid) {
        persisted = pendingPersistedStates.get(statePath) ?? null;
      }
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
  let pendingPersist: PersistedState | null = null;
  let persistInFlight: Promise<void> | null = null;
  let persistSequence = 0;
  const persistedProjectStates = new Map(
    Object.entries(persisted?.projects ?? {}),
  );
  const persistedProjectJson = new Map(
    [...persistedProjectStates].map(([key, project]) => [
      key,
      JSON.stringify(project),
    ]),
  );
  const dirtyProjectKeys = new Set<string>();
  const persist = (changedProjectKey?: string): void => {
    if (statePath === null) return;
    if (stateDirectory === null) return;
    if (changedProjectKey !== undefined)
      dirtyProjectKeys.add(changedProjectKey);
    for (const projectKey of dirtyProjectKeys) {
      const project = projects.get(projectKey);
      if (project === undefined) continue;
      if (project.lists === null && project.details === null) {
        persistedProjectStates.delete(projectKey);
        persistedProjectJson.delete(projectKey);
        continue;
      }
      const serializedProject = {
        ...(project.lists === null
          ? {}
          : { lists: serializeListState(project.lists) }),
        ...(project.details === null
          ? {}
          : { details: serializeDetailState(project.details) }),
      };
      persistedProjectStates.set(projectKey, serializedProject);
      persistedProjectJson.set(projectKey, JSON.stringify(serializedProject));
    }
    dirtyProjectKeys.clear();
    const serializedProjects = [...persistedProjectStates]
      .map(([projectKey]) => {
        const projectJson = persistedProjectJson.get(projectKey);
        if (projectJson === undefined) {
          throw new Error(
            `Missing serialized console sync project ${projectKey}`,
          );
        }
        return `${JSON.stringify(projectKey)}:${projectJson}`;
      })
      .join(',');
    const serialized = `{"revision":${lastRevision},"projects":{${serializedProjects}}}`;
    const nextPersist: PersistedState = {
      revision: lastRevision,
      projects: Object.fromEntries(persistedProjectStates),
    };
    pendingPersist = nextPersist;
    pendingPersistedStates.set(statePath, nextPersist);
    if (persistInFlight !== null) return;
    const persistToWrite = nextPersist;
    const serializedToWrite = serialized;
    pendingPersist = null;
    const temporaryPath = `${statePath}.${process.pid}.${++persistSequence}.tmp`;
    const persistPromise = fs.promises
      .mkdir(stateDirectory, { recursive: true })
      .then(() => fs.promises.writeFile(temporaryPath, serializedToWrite))
      .then(() => fs.promises.rename(temporaryPath, statePath))
      .catch((error: unknown) => {
        console.error('Failed to persist console sync state', error);
      })
      .finally(() => {
        if (pendingPersistedStates.get(statePath) === persistToWrite) {
          pendingPersistedStates.delete(statePath);
        }
        persistInFlight = null;
        if (pendingPersist !== null) persist();
      });
    persistInFlight = persistPromise;
  };
  const flush = async (): Promise<void> => {
    while (persistInFlight !== null) {
      const currentPersist = persistInFlight;
      await currentPersist;
    }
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
      lists: null,
      details: null,
      detailStateNeedsReset: persistedStateWasInvalid,
    };
    const saved = persisted?.projects[key];
    if (saved !== undefined) {
      if (isPersistedListState(saved)) {
        created.lists = deserializeListState(saved);
      } else {
        if (saved.lists !== undefined) {
          created.lists = deserializeListState(saved.lists);
        }
        if (saved.details !== undefined) {
          created.details = deserializeDetailState(saved.details);
        }
      }
    }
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
      persist(`${dataDirectory}\u0000${pjcode}`);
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
    persist(`${dataDirectory}\u0000${pjcode}`);
    return state.lists;
  };

  const detailReadQueues = new Map<string, Promise<void>>();
  const enqueueDetailRead = <T>(
    key: string,
    read: () => Promise<T>,
  ): Promise<T> => {
    // Detail reads share one project state; running them one after another
    // keeps each read's snapshot of state.details from being overwritten.
    const previous = detailReadQueues.get(key) ?? Promise.resolve();
    const result = previous.then(read);
    const settled = result.then(
      () => undefined,
      () => undefined,
    );
    detailReadQueues.set(key, settled);
    void settled.then(() => {
      if (detailReadQueues.get(key) === settled) detailReadQueues.delete(key);
    });
    return result;
  };

  return {
    flush,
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
    readDetails: (dataDirectory, pjcode, since, offset, limit) =>
      enqueueDetailRead(`${dataDirectory}\u0000${pjcode}`, async () => {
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
        const projectDirectory = path.join(dataDirectory, pjcode);
        const bodies = new Map<string, object>();
        const refreshed = await refreshDetailState(
          state.details,
          nextRevision,
          projectDirectory,
          bodies,
        );
        if (refreshed !== state.details) {
          state.details = refreshed;
          persist(`${dataDirectory}\u0000${pjcode}`);
        }
        const details = state.details;
        if (state.detailStateNeedsReset && since !== null) {
          state.detailStateNeedsReset = false;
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
        if (state.detailStateNeedsReset) state.detailStateNeedsReset = false;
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
            details: await Promise.all(
              page.selected.map(async ([id, entry]) => ({
                projectItemId: id,
                revision: entry.revision,
                detail:
                  bodies.get(id) ??
                  (await readDetailBody(projectDirectory, entry)),
              })),
            ),
            removedDetails,
            nextOffset: page.more ? offset + page.selected.length : null,
          },
          oversized: page.oversized,
        };
      }),
  };
};
