import { backfillConsoleDetails } from './consoleDetailSync';

describe('console detail backfill', () => {
  it('commits pages in order and persists the cursor after each committed page', async () => {
    const fetchPage = jest.fn(async ({ cursor }: { cursor: string | null }) =>
      cursor === null
        ? {
            revision: 7,
            details: [
              { projectItemId: 'a', revision: 7, detail: { title: 'A' } },
            ],
            nextCursor: 'after-a',
          }
        : {
            revision: 7,
            details: [
              { projectItemId: 'b', revision: 7, detail: { title: 'B' } },
            ],
            nextCursor: null,
          },
    );
    const saveDetails = jest.fn<
      Promise<void>,
      [Array<{ projectItemId: string }>]
    >(async () => undefined);
    const saveSyncState = jest.fn<Promise<void>, [{ cursor: string | null }]>(
      async () => undefined,
    );

    await backfillConsoleDetails({
      pjcode: 'acme',
      sinceRevision: 4,
      limit: 1,
      loadSyncState: jest.fn(async () => ({ cursor: null })),
      fetchPage,
      saveDetails,
      saveSyncState,
    });

    expect(fetchPage.mock.calls.map(([request]) => request.cursor)).toEqual([
      null,
      'after-a',
    ]);
    expect(
      saveDetails.mock.calls.map(([details]) => details[0].projectItemId),
    ).toEqual(['a', 'b']);
    expect(saveSyncState.mock.calls.map(([state]) => state.cursor)).toEqual([
      'after-a',
      null,
    ]);
  });

  it('resumes from the persisted cursor after a dropped network', async () => {
    const fetchPage = jest.fn(async ({ cursor }: { cursor: string | null }) => {
      if (cursor === 'after-a') {
        return {
          revision: 8,
          details: [{ projectItemId: 'b', revision: 8, detail: {} }],
          nextCursor: null,
        };
      }
      throw new Error('network unavailable');
    });
    await expect(
      backfillConsoleDetails({
        pjcode: 'acme',
        sinceRevision: 7,
        limit: 1,
        loadSyncState: jest.fn(async () => ({ cursor: 'after-a' })),
        fetchPage,
        saveDetails: jest.fn(),
        saveSyncState: jest.fn(),
      }),
    ).resolves.toMatchObject({ nextCursor: null });
    expect(fetchPage).toHaveBeenCalledWith(
      expect.objectContaining({ cursor: 'after-a' }),
    );
  });
});
