import { yieldToMainThread } from './yieldToMainThread';

export type ConsoleStoredTab = {
  document: Record<string, unknown>;
  hasItems: boolean;
  order: string[];
  rows: Record<string, unknown>;
};

export type ConsoleStoredLists = {
  pjcode: string;
  revision: number;
  tabs: Record<string, ConsoleStoredTab>;
};

export type ConsoleListsTabChange = {
  document?: Record<string, unknown>;
  documentRows?: Record<
    string,
    { upserts: Array<{ id: string; row: unknown }>; removed: string[] }
  >;
  documentRemoved?: string[];
  order?: string[];
  upserts: Array<{ id: string; row: unknown }>;
};

export type ConsoleListsResponse = {
  revision: number;
  mode: 'full' | 'delta';
  tabs: Record<string, ConsoleListsTabChange>;
  removedTabs: string[];
};

export type ConsoleListsApplyResult = {
  stored: ConsoleStoredLists;
  changedTabs: string[];
};

const RESYNC = 'resync' as const;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

/**
 * Applies a lists response to the stored state. A delta that cannot be applied
 * consistently returns `'resync'`, and the caller must fetch the full state.
 */
export const applyConsoleListsResponse = (
  pjcode: string,
  stored: ConsoleStoredLists | null,
  response: ConsoleListsResponse,
): ConsoleListsApplyResult | typeof RESYNC => {
  if (response.mode === 'delta' && stored === null) return RESYNC;
  const base: Record<string, ConsoleStoredTab> =
    response.mode === 'full' ? {} : { ...(stored?.tabs ?? {}) };
  for (const removed of response.removedTabs) delete base[removed];
  const changedTabs: string[] = [];
  for (const [tab, change] of Object.entries(response.tabs)) {
    const previous = base[tab];
    if (previous === undefined && change.document === undefined) return RESYNC;
    const document = {
      ...(previous?.document ?? {}),
      ...(change.document ?? {}),
    };
    for (const key of change.documentRemoved ?? []) delete document[key];
    for (const [key, rows] of Object.entries(change.documentRows ?? {})) {
      if (Array.isArray(document[key])) {
        const current = document[key].filter(isRecord);
        const byId = new Map(
          current.map((row) => [
            String(row.storyOptionId ?? row.id ?? row.projectItemId),
            row,
          ]),
        );
        for (const id of rows.removed) byId.delete(id);
        for (const { id, row } of rows.upserts)
          byId.set(id, isRecord(row) ? row : {});
        document[key] = [...byId.values()];
      } else {
        const current = isRecord(document[key]) ? { ...document[key] } : {};
        for (const id of rows.removed) delete current[id];
        for (const { id, row } of rows.upserts) current[id] = row;
        document[key] = current;
      }
    }
    if (document === undefined) return RESYNC;
    const hasItems =
      change.order !== undefined || (previous?.hasItems ?? false);
    const rows: Record<string, unknown> = { ...(previous?.rows ?? {}) };
    for (const { id, row } of change.upserts) rows[id] = row;
    const order = change.order ?? previous?.order ?? [];
    if (hasItems && order.some((id) => !(id in rows))) return RESYNC;
    const keptRows: Record<string, unknown> = {};
    if (hasItems) {
      for (const id of order) keptRows[id] = rows[id];
    }
    base[tab] = { document, hasItems, order, rows: keptRows };
    changedTabs.push(tab);
  }
  return {
    stored: { pjcode, revision: response.revision, tabs: base },
    changedTabs,
  };
};

/** Rebuilds the list payload that a tab's list endpoint would return. */
export const buildConsoleTabPayload = (
  tab: ConsoleStoredTab,
): Record<string, unknown> =>
  tab.hasItems
    ? { ...tab.document, items: tab.order.map((id) => tab.rows[id]) }
    : { ...tab.document };

export const isConsoleListsResponse = (
  value: unknown,
): value is ConsoleListsResponse =>
  isRecord(value) &&
  typeof value.revision === 'number' &&
  Number.isSafeInteger(value.revision) &&
  value.revision >= 0 &&
  (value.mode === 'full' || value.mode === 'delta') &&
  isRecord(value.tabs) &&
  Array.isArray(value.removedTabs);

export type ConsoleListsSyncInput = {
  pjcode: string;
  readStored: (pjcode: string) => Promise<ConsoleStoredLists | null>;
  writeStored: (stored: ConsoleStoredLists) => Promise<void>;
  fetchLists: (
    pjcode: string,
    sinceRevision: number | null,
    signal: AbortSignal,
  ) => Promise<unknown>;
  signal: AbortSignal;
};

/**
 * Fetches only the changes after the stored revision, falling back to the full
 * state when the server says the stored revision is no longer retained.
 */
export const syncConsoleProjectLists = async (
  input: ConsoleListsSyncInput,
): Promise<ConsoleListsApplyResult> => {
  const stored = await input.readStored(input.pjcode);
  const attempt = async (
    since: number | null,
  ): Promise<ConsoleListsApplyResult | typeof RESYNC> => {
    const body = await input.fetchLists(input.pjcode, since, input.signal);
    if (!isConsoleListsResponse(body)) {
      throw new Error('Invalid console list response');
    }
    if (body.mode === 'full') {
      const rowCount = Object.values(body.tabs).reduce(
        (count, tab) => count + tab.upserts.length,
        0,
      );
      for (let offset = 50; offset < rowCount; offset += 50) {
        await yieldToMainThread();
      }
    }
    return applyConsoleListsResponse(input.pjcode, stored, body);
  };
  const first = await attempt(stored?.revision ?? null);
  const applied = first === RESYNC ? await attempt(null) : first;
  if (applied === RESYNC) {
    throw new Error('Console list full state could not be applied');
  }
  await input.writeStored(applied.stored);
  return applied;
};
