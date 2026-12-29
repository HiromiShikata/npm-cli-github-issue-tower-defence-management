import {
  CONSOLE_STATUS_CHANGE_PATH,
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
});
