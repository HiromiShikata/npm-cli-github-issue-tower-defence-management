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
