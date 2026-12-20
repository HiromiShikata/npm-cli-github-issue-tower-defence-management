import { fetchConsoleSyncPayload } from './consoleSyncClient';

const response = (status: number, body: unknown) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => body,
});

const validPayload = {
  schemaVersion: 1,
  pjcode: 'acme',
  syncedAt: '2026-12-19T00:00:00.000Z',
  lists: {},
  details: [],
  revision: 1,
  sinceRevision: null,
  detailProjectItemIds: [],
  completeness: { itemCount: 0, commentsCompleteCount: 0 },
};

describe('fetchConsoleSyncPayload', () => {
  it.each([
    {
      name: 'network failure',
      fetchFn: jest.fn().mockRejectedValue(new TypeError('offline')),
      expected: { kind: 'network', reason: 'offline' },
    },
    {
      name: 'HTTP failure',
      fetchFn: jest.fn().mockResolvedValue(response(503, {})),
      expected: { kind: 'http', status: 503 },
    },
    {
      name: 'valid response',
      fetchFn: jest.fn().mockResolvedValue(response(200, validPayload)),
      expected: validPayload,
    },
  ])('maps a $name to a value', async ({ fetchFn, expected }) => {
    await expect(
      fetchConsoleSyncPayload({
        baseUrl: 'https://console.example',
        pjcode: 'acme',
        fetchFn: fetchFn as typeof fetch,
      }),
    ).resolves.toEqual(expected);
  });

  it.each([
    {
      sinceRevision: 7,
      expectedUrl: 'https://console.example/projects/acme/sync.json?since=7',
    },
    {
      sinceRevision: undefined,
      expectedUrl: 'https://console.example/projects/acme/sync.json',
    },
    {
      sinceRevision: null,
      expectedUrl: 'https://console.example/projects/acme/sync.json',
    },
  ])(
    'requests the expected sync URL for sinceRevision $sinceRevision',
    async ({ sinceRevision, expectedUrl }) => {
      const fetchFn = jest.fn().mockResolvedValue(response(200, validPayload));
      await fetchConsoleSyncPayload({
        baseUrl: 'https://console.example',
        pjcode: 'acme',
        fetchFn: fetchFn as typeof fetch,
        sinceRevision,
      });
      expect(fetchFn).toHaveBeenCalledWith(expectedUrl);
    },
  );
});

describe('fetchConsoleSyncPayload request tags', () => {
  it.each([
    {
      sinceRevision: undefined,
      knownSyncTag: undefined,
      expected: ['https://console.example/projects/acme/sync.json'],
    },
    {
      sinceRevision: 3,
      knownSyncTag: undefined,
      expected: ['https://console.example/projects/acme/sync.json?since=3'],
    },
    {
      sinceRevision: 3,
      knownSyncTag: '3:no-timer',
      expected: [
        'https://console.example/projects/acme/sync.json?since=3',
        { headers: { 'If-None-Match': '"3:no-timer"' } },
      ],
    },
  ])('constructs the request for the stored tag state', async (testCase) => {
    const fetchFn = jest.fn().mockResolvedValue(response(200, validPayload));
    await fetchConsoleSyncPayload({
      baseUrl: 'https://console.example',
      pjcode: 'acme',
      fetchFn: fetchFn as typeof fetch,
      sinceRevision: testCase.sinceRevision,
      knownSyncTag: testCase.knownSyncTag,
    });
    expect(fetchFn).toHaveBeenCalledWith(...testCase.expected);
  });

  it('maps a 304 response to unchanged even when ok is false', async () => {
    const fetchFn = jest.fn().mockResolvedValue(response(304, {}));
    await expect(
      fetchConsoleSyncPayload({
        baseUrl: 'https://console.example',
        pjcode: 'acme',
        fetchFn: fetchFn as typeof fetch,
        sinceRevision: 3,
        knownSyncTag: '3:no-timer',
      }),
    ).resolves.toEqual({ kind: 'unchanged' });
  });
});
