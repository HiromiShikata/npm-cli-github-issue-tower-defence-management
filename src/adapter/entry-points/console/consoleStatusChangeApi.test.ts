import {
  CONSOLE_STATUS_CHANGE_PATH,
  parseStatusChangeRequest,
  parseStatusChangeUrls,
} from './consoleStatusChangeApi';

describe('console status change API contract', () => {
  it('exports the status change endpoint path', () => {
    expect(CONSOLE_STATUS_CHANGE_PATH).toBe('/api/statuschange');
  });

  it('accepts one to one hundred URL strings and rejects malformed bodies', () => {
    const cases: Array<{ body: unknown; urls: string[] | null }> = [
      {
        body: { urls: ['https://github.com/acme/repo/issues/1'] },
        urls: ['https://github.com/acme/repo/issues/1'],
      },
      {
        body: {
          urls: Array.from(
            { length: 100 },
            (_, index) => `https://github.com/acme/repo/issues/${index + 1}`,
          ),
        },
        urls: Array.from(
          { length: 100 },
          (_, index) => `https://github.com/acme/repo/issues/${index + 1}`,
        ),
      },
      { body: null, urls: null },
      { body: {}, urls: null },
      { body: { urls: [] }, urls: null },
      {
        body: { urls: ['https://github.com/acme/repo/issues/1', 3] },
        urls: null,
      },
      {
        body: {
          urls: Array.from(
            { length: 101 },
            () => 'https://github.com/acme/repo/issues/1',
          ),
        },
        urls: null,
      },
    ];
    for (const testCase of cases) {
      expect(parseStatusChangeUrls(testCase.body)).toEqual(testCase.urls);
    }
  });

  it('parses combined URL and itemId requests at the count boundaries', () => {
    const cases: Array<{
      body: unknown;
      parsed: { urls: string[]; itemIds: string[] } | null;
    }> = [
      { body: { urls: ['url'] }, parsed: { urls: ['url'], itemIds: [] } },
      { body: { itemIds: ['id'] }, parsed: { urls: [], itemIds: ['id'] } },
      { body: { urls: ['url'], itemIds: ['id'] }, parsed: { urls: ['url'], itemIds: ['id'] } },
      { body: { itemIds: Array.from({ length: 100 }, (_, i) => `id-${i}`) }, parsed: { urls: [], itemIds: Array.from({ length: 100 }, (_, i) => `id-${i}`) } },
      { body: { urls: Array(50).fill('url'), itemIds: Array(50).fill('id') }, parsed: { urls: Array(50).fill('url'), itemIds: Array(50).fill('id') } },
      { body: null, parsed: null },
      { body: {}, parsed: null },
      { body: { urls: [], itemIds: [] }, parsed: null },
      { body: { urls: ['url', 1] }, parsed: null },
      { body: { itemIds: ['id', null] }, parsed: null },
      { body: { urls: 'url' }, parsed: null },
      { body: { itemIds: 'id' }, parsed: null },
      { body: { urls: Array(51).fill('url'), itemIds: Array(50).fill('id') }, parsed: null },
    ];
    for (const testCase of cases) {
      expect(parseStatusChangeRequest(testCase.body)).toEqual(testCase.parsed);
    }
  });
});
