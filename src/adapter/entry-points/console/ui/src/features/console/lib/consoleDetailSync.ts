export type ConsoleDetailPage = {
  revision: number;
  resetRequired?: boolean;
  details: Array<{
    projectItemId: string;
    revision: number;
    updatedAt?: string;
    detail: object;
  }>;
  nextCursor: string | null;
};
export const backfillConsoleDetails = async (input: {
  pjcode: string;
  sinceRevision: number;
  limit: number;
  loadSyncState: () => Promise<{ cursor: string | null }>;
  fetchPage: (request: {
    pjcode: string;
    sinceRevision: number;
    limit: number;
    cursor: string | null;
    signal?: AbortSignal;
  }) => Promise<ConsoleDetailPage>;
  saveDetails: (details: ConsoleDetailPage['details']) => Promise<void>;
  saveSyncState: (state: { cursor: string | null }) => Promise<void>;
  signal?: AbortSignal;
  pageCap?: number;
}): Promise<{ nextCursor: string | null }> => {
  let cursor = (await input.loadSyncState()).cursor;
  for (let pageNumber = 0; pageNumber < (input.pageCap ?? 1000); pageNumber++) {
    if (input.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    const previousCursor = cursor;
    const page = await input.fetchPage({
      pjcode: input.pjcode,
      sinceRevision: input.sinceRevision,
      limit: input.limit,
      cursor,
      signal: input.signal,
    });
    if (page.resetRequired) return { nextCursor: null };
    await input.saveDetails(page.details);
    cursor = page.nextCursor;
    await input.saveSyncState({ cursor });
    if (cursor === null || cursor === previousCursor)
      return { nextCursor: cursor };
  }
  return { nextCursor: cursor };
};
