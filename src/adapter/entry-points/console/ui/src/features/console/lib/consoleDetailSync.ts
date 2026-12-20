export type ConsoleDetailPage = {
  revision: number;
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
  }) => Promise<ConsoleDetailPage>;
  saveDetails: (details: ConsoleDetailPage['details']) => Promise<void>;
  saveSyncState: (state: { cursor: string | null }) => Promise<void>;
}): Promise<{ nextCursor: string | null }> => {
  let cursor = (await input.loadSyncState()).cursor;
  while (true) {
    const page = await input.fetchPage({
      pjcode: input.pjcode,
      sinceRevision: input.sinceRevision,
      limit: input.limit,
      cursor,
    });
    await input.saveDetails(page.details);
    cursor = page.nextCursor;
    await input.saveSyncState({ cursor });
    if (cursor === null) return { nextCursor: null };
  }
};
