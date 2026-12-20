import {
  applyConsoleListsResponse,
  buildConsoleTabPayload,
  type ConsoleListsResponse,
  type ConsoleStoredLists,
  syncConsoleProjectLists,
} from './consoleListSync';

const fullResponse: ConsoleListsResponse = {
  revision: 10,
  mode: 'full',
  tabs: {
    prs: {
      document: { statusOptions: [{ name: 'Todo' }] },
      order: ['a', 'b'],
      upserts: [
        { id: 'a', row: { projectItemId: 'a', title: 'A' } },
        { id: 'b', row: { projectItemId: 'b', title: 'B' } },
      ],
    },
    stories: { document: { stories: [] }, upserts: [] },
  },
  removedTabs: [],
};

const storedFrom = (response: ConsoleListsResponse): ConsoleStoredLists => {
  const result = applyConsoleListsResponse('acme', null, response);
  if (result === 'resync') throw new Error('unexpected resync');
  return result.stored;
};

describe('applyConsoleListsResponse', () => {
  it.each([
    [
      'a full response rebuilds every tab payload in order',
      'full',
      (stored: ConsoleStoredLists) => ({
        prs: buildConsoleTabPayload(stored.tabs.prs),
        stories: buildConsoleTabPayload(stored.tabs.stories),
      }),
      {
        prs: {
          statusOptions: [{ name: 'Todo' }],
          items: [
            { projectItemId: 'a', title: 'A' },
            { projectItemId: 'b', title: 'B' },
          ],
        },
        stories: { stories: [] },
      },
    ],
  ])('%s', (_label, _mode, build, expected) => {
    expect(build(storedFrom(fullResponse))).toEqual(expected);
  });

  it('replaces only the changed row and keeps the order of unchanged rows', () => {
    const stored = storedFrom(fullResponse);
    const result = applyConsoleListsResponse('acme', stored, {
      revision: 11,
      mode: 'delta',
      tabs: {
        prs: {
          upserts: [{ id: 'b', row: { projectItemId: 'b', title: 'B2' } }],
        },
      },
      removedTabs: [],
    });
    if (result === 'resync') throw new Error('unexpected resync');
    expect(result.changedTabs).toEqual(['prs']);
    expect(result.stored.revision).toBe(11);
    expect(buildConsoleTabPayload(result.stored.tabs.prs).items).toEqual([
      { projectItemId: 'a', title: 'A' },
      { projectItemId: 'b', title: 'B2' },
    ]);
  });

  it('drops a removed row when the new order no longer lists it', () => {
    const stored = storedFrom(fullResponse);
    const result = applyConsoleListsResponse('acme', stored, {
      revision: 12,
      mode: 'delta',
      tabs: { prs: { order: ['b'], upserts: [] } },
      removedTabs: [],
    });
    if (result === 'resync') throw new Error('unexpected resync');
    expect(buildConsoleTabPayload(result.stored.tabs.prs).items).toEqual([
      { projectItemId: 'b', title: 'B' },
    ]);
  });

  it('keeps the stored items when a delta changes only the document', () => {
    const stored = storedFrom(fullResponse);
    const result = applyConsoleListsResponse('acme', stored, {
      revision: 13,
      mode: 'delta',
      tabs: {
        prs: { document: { statusOptions: [{ name: 'Done' }] }, upserts: [] },
      },
      removedTabs: [],
    });
    if (result === 'resync') throw new Error('unexpected resync');
    expect(buildConsoleTabPayload(result.stored.tabs.prs)).toEqual({
      statusOptions: [{ name: 'Done' }],
      items: [
        { projectItemId: 'a', title: 'A' },
        { projectItemId: 'b', title: 'B' },
      ],
    });
  });

  it('removes a tab listed in removedTabs', () => {
    const stored = storedFrom(fullResponse);
    const result = applyConsoleListsResponse('acme', stored, {
      revision: 14,
      mode: 'delta',
      tabs: {},
      removedTabs: ['stories'],
    });
    if (result === 'resync') throw new Error('unexpected resync');
    expect(Object.keys(result.stored.tabs)).toEqual(['prs']);
  });

  it.each([
    [
      'a delta with no stored state',
      null,
      { revision: 1, mode: 'delta' as const, tabs: {}, removedTabs: [] },
    ],
    [
      'a delta that orders a row it never received',
      storedFrom(fullResponse),
      {
        revision: 2,
        mode: 'delta' as const,
        tabs: { prs: { order: ['missing'], upserts: [] } },
        removedTabs: [],
      },
    ],
    [
      'a delta that carries no document for a new tab',
      storedFrom(fullResponse),
      {
        revision: 2,
        mode: 'delta' as const,
        tabs: { queued: { upserts: [] } },
        removedTabs: [],
      },
    ],
  ])('asks for a full resync on %s', (_label, stored, response) => {
    expect(applyConsoleListsResponse('acme', stored, response)).toBe('resync');
  });
});

describe('syncConsoleProjectLists', () => {
  it('asks for the delta since the stored revision and writes the merged state', async () => {
    const stored = storedFrom(fullResponse);
    const written: ConsoleStoredLists[] = [];
    const requests: Array<number | null> = [];
    const result = await syncConsoleProjectLists({
      pjcode: 'acme',
      readStored: async () => stored,
      writeStored: async (value) => {
        written.push(value);
      },
      fetchLists: async (_pjcode, since) => {
        requests.push(since);
        return {
          revision: 11,
          mode: 'delta',
          tabs: {
            prs: {
              upserts: [{ id: 'a', row: { projectItemId: 'a', title: 'A2' } }],
            },
          },
          removedTabs: [],
        };
      },
      signal: new AbortController().signal,
    });
    expect(requests).toEqual([10]);
    expect(result.changedTabs).toEqual(['prs']);
    expect(written).toHaveLength(1);
    expect(written[0].revision).toBe(11);
  });

  it('falls back to the full state when the delta cannot be applied', async () => {
    const stored = storedFrom(fullResponse);
    const requests: Array<number | null> = [];
    await syncConsoleProjectLists({
      pjcode: 'acme',
      readStored: async () => stored,
      writeStored: async () => undefined,
      fetchLists: async (_pjcode, since) => {
        requests.push(since);
        return since === null
          ? fullResponse
          : {
              revision: 12,
              mode: 'delta',
              tabs: { prs: { order: ['x'], upserts: [] } },
              removedTabs: [],
            };
      },
      signal: new AbortController().signal,
    });
    expect(requests).toEqual([10, null]);
  });

  it('rejects a body that is not a lists response', async () => {
    await expect(
      syncConsoleProjectLists({
        pjcode: 'acme',
        readStored: async () => null,
        writeStored: async () => undefined,
        fetchLists: async () => ({ unexpected: true }),
        signal: new AbortController().signal,
      }),
    ).rejects.toThrow('Invalid console list response');
  });
});
