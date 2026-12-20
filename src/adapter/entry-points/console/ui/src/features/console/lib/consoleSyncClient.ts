import {
  type ConsoleSyncPayload,
  parseConsoleSyncPayload,
} from '../logic/consoleSyncPayload';

export type ConsoleSyncFetchError =
  | { kind: 'network'; reason: string }
  | { kind: 'http'; status: number }
  | { kind: 'invalid'; reason: string };

export type ConsoleSyncUnchanged = { kind: 'unchanged' };

export const fetchConsoleSyncPayload = async (options: {
  baseUrl: string;
  pjcode: string;
  fetchFn: typeof fetch;
  sinceRevision?: number | null;
  knownSyncTag?: string | null;
}): Promise<
  ConsoleSyncPayload | ConsoleSyncFetchError | ConsoleSyncUnchanged
> => {
  try {
    const url = `${options.baseUrl.replace(/\/$/, '')}/projects/${encodeURIComponent(options.pjcode)}/sync.json`;
    const sinceUrl = `${url}?since=${options.sinceRevision}`;
    const response = await (options.sinceRevision === null ||
    options.sinceRevision === undefined
      ? options.fetchFn(url)
      : options.knownSyncTag === null || options.knownSyncTag === undefined
        ? options.fetchFn(sinceUrl)
        : options.fetchFn(sinceUrl, {
            headers: { 'If-None-Match': `"${options.knownSyncTag}"` },
          }));
    if (response.status === 304) return { kind: 'unchanged' };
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
