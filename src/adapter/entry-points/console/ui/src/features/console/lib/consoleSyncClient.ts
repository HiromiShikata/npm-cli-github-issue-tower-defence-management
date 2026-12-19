import {
  parseConsoleSyncPayload,
  type ConsoleSyncPayload,
} from '../logic/consoleSyncPayload';

export type ConsoleSyncFetchError =
  | { kind: 'network'; reason: string }
  | { kind: 'http'; status: number }
  | { kind: 'invalid'; reason: string };

export const fetchConsoleSyncPayload = async (options: {
  baseUrl: string;
  pjcode: string;
  fetchFn: typeof fetch;
}): Promise<ConsoleSyncPayload | ConsoleSyncFetchError> => {
  try {
    const response = await options.fetchFn(
      `${options.baseUrl.replace(/\/$/, '')}/projects/${encodeURIComponent(options.pjcode)}/sync.json`,
    );
    if (!response.ok) return { kind: 'http', status: response.status };
    const parsed = parseConsoleSyncPayload(await response.json());
    return parsed;
  } catch (error) {
    return { kind: 'network', reason: error instanceof Error ? error.message : String(error) };
  }
};
