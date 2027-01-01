import { openConsoleSyncDatabase } from './consoleSyncDatabase';

export type ConsoleStoredDetail = {
  pjcode: string;
  projectItemId: string;
  revision: number;
  detail: object;
};

const readStoredDetails = (): Promise<ConsoleStoredDetail[]> =>
  new Promise((resolve, reject) => {
    void openConsoleSyncDatabase().then((database) => {
      const request = database
        .transaction('projectDetails', 'readonly')
        .objectStore('projectDetails')
        .getAll();
      request.onsuccess = () =>
        resolve(request.result as ConsoleStoredDetail[]);
      request.onerror = () => reject(request.error);
    }, reject);
  });

export const readStoredConsoleDetail = (
  pjcode: string,
  projectItemId: string,
): Promise<ConsoleStoredDetail | null> =>
  new Promise((resolve, reject) => {
    void openConsoleSyncDatabase().then((database) => {
      const request = database
        .transaction('projectDetails', 'readonly')
        .objectStore('projectDetails')
        .get([pjcode, projectItemId]);
      request.onsuccess = () =>
        resolve((request.result as ConsoleStoredDetail | undefined) ?? null);
      request.onerror = () => reject(request.error);
    }, reject);
  });

export const readStoredConsolePayload = async (
  payloadKey: string,
): Promise<{ payload: unknown; asOf: number | null } | undefined> => {
  const details = await readStoredDetails();
  let selected: { payload: unknown; asOf: number | null } | undefined;
  for (const record of details) {
    const detail = record.detail as {
      payloads?: unknown;
      sourceUpdatedAt?: unknown;
    };
    if (detail.payloads === null || typeof detail.payloads !== 'object')
      continue;
    const payload = (detail.payloads as Record<string, unknown>)[payloadKey];
    if (payload === undefined) continue;
    const parsedAsOf =
      typeof detail.sourceUpdatedAt === 'string'
        ? Date.parse(detail.sourceUpdatedAt)
        : NaN;
    const asOf = Number.isFinite(parsedAsOf) ? parsedAsOf : null;
    if (
      selected === undefined ||
      (asOf !== null && (selected.asOf === null || asOf > selected.asOf))
    ) {
      selected = { payload, asOf };
    }
  }
  return selected;
};
