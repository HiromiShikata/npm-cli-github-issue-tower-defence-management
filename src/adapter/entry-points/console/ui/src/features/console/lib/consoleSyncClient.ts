import {
  type ConsoleSyncPayload,
  parseConsoleSyncPayload,
} from '../logic/consoleSyncPayload';

export type ConsoleSyncFetchError =
  | { kind: 'network'; reason: string }
  | { kind: 'http'; status: number }
  | { kind: 'invalid'; reason: string };

export const fetchConsoleSyncPayload = async (options: {
  baseUrl: string;
  pjcode: string;
  fetchFn: typeof fetch;
  sinceRevision?: number | null;
}): Promise<ConsoleSyncPayload | ConsoleSyncFetchError> => {
  try {
    const url = `${options.baseUrl.replace(/\/$/, '')}/projects/${encodeURIComponent(options.pjcode)}/sync.json`;
    const response = await options.fetchFn(
      options.sinceRevision === null || options.sinceRevision === undefined
        ? url
        : `${url}?since=${options.sinceRevision}`,
    );
    if (
      response.ok === false ||
      (typeof response.ok !== 'boolean' &&
        typeof response.status === 'number' &&
        response.status >= 400)
    )
      return { kind: 'http', status: response.status };
    const parsed = parseConsoleSyncPayload(await response.json());
    return parsed;
  } catch (error) {
    return {
      kind: 'network',
      reason: error instanceof Error ? error.message : String(error),
    };
  }
};
