import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { monitorEventLoopDelay } from 'node:perf_hooks';

import { CONSOLE_LIST_TAB_NAMES } from './consoleTabNames';
import {
  CONSOLE_ITEM_DETAIL_ENDPOINTS,
  collectConsoleItemDetailTargets,
  consoleItemDetailFilePath,
  consoleItemDetailPayloadKey,
  writeConsoleItemDetailFiles,
  type ConsoleItemDetailReader,
  type ConsoleItemDetailTarget,
} from './consoleItemDetailWriter';

type ListItem = {
  projectItemId: string;
  url: string;
  isPr: boolean;
  updatedAt: string | null;
};

type ApiQuota = { core: number; graphql: number };

type PassOptions = Omit<
  Parameters<typeof writeConsoleItemDetailFiles>[0],
  'budget'
> & {
  budget?: (url: string) => Promise<ApiQuota | null>;
  onItemFailed?: (target: ConsoleItemDetailTarget, error: unknown) => void;
};

const pass = (options: PassOptions) => writeConsoleItemDetailFiles(options);

const writeList = (
  dataDirectory: string,
  pjcode: string,
  tab: string,
  items: ListItem[],
): void => {
  const filePath = path.join(dataDirectory, pjcode, tab, 'list.json');
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify({ items, stories: [] }));
};

const recordOf = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : {};

const readDetail = (
  dataDirectory: string,
  pjcode: string,
  tab: string,
  projectItemId: string,
): Record<string, unknown> | null => {
  const filePath = consoleItemDetailFilePath(
    dataDirectory,
    pjcode,
    tab,
    projectItemId,
  );
  if (!fs.existsSync(filePath)) return null;
  const parsed: unknown = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  if (typeof parsed !== 'object' || parsed === null) return null;
  return Object.fromEntries(Object.entries(parsed));
};

const detailFilesOf = (dataDirectory: string, pjcode: string): string[] =>
  CONSOLE_LIST_TAB_NAMES.flatMap((tab) => {
    const directory = path.join(dataDirectory, pjcode, tab, 'detail');
    return fs.existsSync(directory)
      ? fs.readdirSync(directory).map((name) => `${tab}/${name}`)
      : [];
  });

const okReader = (
  calls: Array<{ endpointPath: string; url: string }>,
  overrides: Partial<Record<string, unknown>> = {},
): ConsoleItemDetailReader => {
  return async (endpointPath, url) => {
    calls.push({ endpointPath, url });
    const bodies: Record<string, unknown> = {
      [CONSOLE_ITEM_DETAIL_ENDPOINTS.itemBody]: { body: `body of ${url}` },
      [CONSOLE_ITEM_DETAIL_ENDPOINTS.comments]: { comments: [] },
      [CONSOLE_ITEM_DETAIL_ENDPOINTS.issueTitle]: { title: 't', state: 'OPEN' },
      [CONSOLE_ITEM_DETAIL_ENDPOINTS.crossReferences]: {
        crossReferences: [],
      },
      [CONSOLE_ITEM_DETAIL_ENDPOINTS.prFiles]: { files: [] },
      [CONSOLE_ITEM_DETAIL_ENDPOINTS.prCommits]: { commits: [] },
      [CONSOLE_ITEM_DETAIL_ENDPOINTS.pullRequestStatus]: { mergeable: 'OK' },
      [CONSOLE_ITEM_DETAIL_ENDPOINTS.relatedPrs]: { relatedPullRequests: [] },
      ...overrides,
    };
    return { statusCode: 200, body: bodies[endpointPath] };
  };
};

describe('writeConsoleItemDetailFiles', () => {
  let dataDirectory: string;
  const pjcode = 'acme';

  beforeEach(() => {
    dataDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'detail-writer-'));
  });

  afterEach(() => {
    fs.rmSync(dataDirectory, { recursive: true, force: true });
  });

  it('writes a detail file for every board item, including list and story items', async () => {
    writeList(dataDirectory, pjcode, 'todo-by-human', [
      {
        projectItemId: 'a',
        url: 'https://github.com/o/r/issues/1',
        isPr: false,
        updatedAt: '2026-01-01T00:00:00Z',
      },
    ]);
    writeList(dataDirectory, pjcode, 'prs', [
      {
        projectItemId: 'b',
        url: 'https://github.com/o/r/pull/2',
        isPr: true,
        updatedAt: '2026-01-02T00:00:00Z',
      },
    ]);
    const calls: Array<{ endpointPath: string; url: string }> = [];

    const result = await pass({
      dataDirectory,
      pjcode,
      read: okReader(calls),
    });

    expect(result).toEqual({
      written: 2,
      current: 2,
      failed: 0,
      stoppedByRateLimit: false,
    });
    const issue = readDetail(dataDirectory, pjcode, 'todo-by-human', 'a');
    expect(issue?.sourceUpdatedAt).toBe('2026-01-01T00:00:00Z');
    expect(issue?.payloads).toMatchObject({
      [consoleItemDetailPayloadKey(
        CONSOLE_ITEM_DETAIL_ENDPOINTS.itemBody,
        'https://github.com/o/r/issues/1',
      )]: { body: 'body of https://github.com/o/r/issues/1' },
    });
    expect(readDetail(dataDirectory, pjcode, 'prs', 'b')).not.toBeNull();
  });

  it('includes the crossReferences of every item, not only its body', async () => {
    writeList(dataDirectory, pjcode, 'todo-by-human', [
      {
        projectItemId: 'a',
        url: 'https://github.com/o/r/issues/1',
        isPr: false,
        updatedAt: '2026-01-01T00:00:00Z',
      },
    ]);
    const calls: Array<{ endpointPath: string; url: string }> = [];

    await pass({
      dataDirectory,
      pjcode,
      read: okReader(calls),
    });

    expect(calls).toContainEqual({
      endpointPath: CONSOLE_ITEM_DETAIL_ENDPOINTS.crossReferences,
      url: 'https://github.com/o/r/issues/1',
    });
    const detail = readDetail(dataDirectory, pjcode, 'todo-by-human', 'a');
    expect(
      recordOf(recordOf(detail).payloads)[
        consoleItemDetailPayloadKey(
          CONSOLE_ITEM_DETAIL_ENDPOINTS.crossReferences,
          'https://github.com/o/r/issues/1',
        )
      ],
    ).toEqual({ crossReferences: [] });
  });

  it('fetches the files and commits of related pull requests', async () => {
    const prUrl = 'https://github.com/o/r/pull/9';
    writeList(dataDirectory, pjcode, 'todo-by-human', [
      {
        projectItemId: 'a',
        url: 'https://github.com/o/r/issues/1',
        isPr: false,
        updatedAt: '2026-01-01T00:00:00Z',
      },
    ]);
    const calls: Array<{ endpointPath: string; url: string }> = [];

    await pass({
      dataDirectory,
      pjcode,
      read: okReader(calls, {
        [CONSOLE_ITEM_DETAIL_ENDPOINTS.relatedPrs]: {
          relatedPullRequests: [{ url: prUrl }],
        },
      }),
    });

    expect(calls).toContainEqual({
      endpointPath: CONSOLE_ITEM_DETAIL_ENDPOINTS.prFiles,
      url: prUrl,
    });
    expect(calls).toContainEqual({
      endpointPath: CONSOLE_ITEM_DETAIL_ENDPOINTS.prCommits,
      url: prUrl,
    });
  });

  it('does not fetch an item again while its updatedAt is unchanged', async () => {
    writeList(dataDirectory, pjcode, 'todo-by-human', [
      {
        projectItemId: 'a',
        url: 'https://github.com/o/r/issues/1',
        isPr: false,
        updatedAt: '2026-01-01T00:00:00Z',
      },
    ]);
    await pass({
      dataDirectory,
      pjcode,
      read: okReader([]),
    });
    const calls: Array<{ endpointPath: string; url: string }> = [];

    const second = await pass({
      dataDirectory,
      pjcode,
      read: okReader(calls),
    });

    expect(calls).toHaveLength(0);
    expect(second).toMatchObject({ written: 0, current: 1 });
  });

  it('fetches again when the item was updated after its detail was written', async () => {
    writeList(dataDirectory, pjcode, 'todo-by-human', [
      {
        projectItemId: 'a',
        url: 'https://github.com/o/r/issues/1',
        isPr: false,
        updatedAt: '2026-01-01T00:00:00Z',
      },
    ]);
    await pass({
      dataDirectory,
      pjcode,
      read: okReader([]),
    });
    writeList(dataDirectory, pjcode, 'todo-by-human', [
      {
        projectItemId: 'a',
        url: 'https://github.com/o/r/issues/1',
        isPr: false,
        updatedAt: '2026-01-05T00:00:00Z',
      },
    ]);

    const result = await pass({
      dataDirectory,
      pjcode,
      read: okReader([]),
    });

    expect(result.written).toBe(1);
    expect(
      readDetail(dataDirectory, pjcode, 'todo-by-human', 'a')?.sourceUpdatedAt,
    ).toBe('2026-01-05T00:00:00Z');
  });

  it('fetches an item again when it is updated while its detail is being fetched', async () => {
    writeList(dataDirectory, pjcode, 'todo-by-human', [
      {
        projectItemId: 'a',
        url: 'https://github.com/o/r/issues/1',
        isPr: false,
        updatedAt: '2026-01-01T00:00:00Z',
      },
    ]);
    const baseReader = okReader([]);
    let updated = false;
    const reader: ConsoleItemDetailReader = async (endpointPath, url) => {
      if (!updated && endpointPath === CONSOLE_ITEM_DETAIL_ENDPOINTS.comments) {
        updated = true;
        writeList(dataDirectory, pjcode, 'todo-by-human', [
          {
            projectItemId: 'a',
            url: 'https://github.com/o/r/issues/1',
            isPr: false,
            updatedAt: '2026-01-03T00:00:00Z',
          },
        ]);
      }
      return baseReader(endpointPath, url);
    };

    const result = await pass({
      dataDirectory,
      pjcode,
      read: reader,
    });

    expect(result.written).toBe(2);
    expect(
      readDetail(dataDirectory, pjcode, 'todo-by-human', 'a')?.sourceUpdatedAt,
    ).toBe('2026-01-03T00:00:00Z');
  });

  it('stops on a rate limit, keeps the files already written, and resumes on the next pass', async () => {
    writeList(dataDirectory, pjcode, 'todo-by-human', [
      {
        projectItemId: 'a',
        url: 'https://github.com/o/r/issues/1',
        isPr: false,
        updatedAt: '2026-01-02T00:00:00Z',
      },
      {
        projectItemId: 'b',
        url: 'https://github.com/o/r/issues/2',
        isPr: false,
        updatedAt: '2026-01-01T00:00:00Z',
      },
    ]);
    let limited = true;
    const reader: ConsoleItemDetailReader = async (endpointPath, url) => {
      if (limited && url.endsWith('/issues/2')) {
        return { statusCode: 429, body: { error: 'rate limited' } };
      }
      return okReader([])(endpointPath, url);
    };

    const first = await pass({
      dataDirectory,
      pjcode,
      read: reader,
    });

    expect(first.stoppedByRateLimit).toBe(true);
    expect(first.written).toBe(1);
    expect(
      readDetail(dataDirectory, pjcode, 'todo-by-human', 'a'),
    ).not.toBeNull();
    expect(readDetail(dataDirectory, pjcode, 'todo-by-human', 'b')).toBeNull();

    limited = false;
    const second = await pass({
      dataDirectory,
      pjcode,
      read: reader,
    });

    expect(second).toMatchObject({
      written: 1,
      current: 2,
      stoppedByRateLimit: false,
    });
    expect(
      readDetail(dataDirectory, pjcode, 'todo-by-human', 'b'),
    ).not.toBeNull();
  });

  it('fetches the most recently updated items first', async () => {
    writeList(dataDirectory, pjcode, 'todo-by-human', [
      {
        projectItemId: 'old',
        url: 'https://github.com/o/r/issues/1',
        isPr: false,
        updatedAt: '2026-01-01T00:00:00Z',
      },
      {
        projectItemId: 'new',
        url: 'https://github.com/o/r/issues/2',
        isPr: false,
        updatedAt: '2026-01-09T00:00:00Z',
      },
    ]);
    const calls: Array<{ endpointPath: string; url: string }> = [];

    await pass({
      dataDirectory,
      pjcode,
      read: okReader(calls),
    });

    const firstIssueCall = calls.find(
      (call) => call.endpointPath === CONSOLE_ITEM_DETAIL_ENDPOINTS.itemBody,
    );
    expect(firstIssueCall?.url).toBe('https://github.com/o/r/issues/2');
  });

  it('skips a failing item without blocking the other items', async () => {
    writeList(dataDirectory, pjcode, 'todo-by-human', [
      {
        projectItemId: 'a',
        url: 'https://github.com/o/r/issues/1',
        isPr: false,
        updatedAt: '2026-01-02T00:00:00Z',
      },
      {
        projectItemId: 'b',
        url: 'https://github.com/o/r/issues/2',
        isPr: false,
        updatedAt: '2026-01-01T00:00:00Z',
      },
    ]);
    const reader: ConsoleItemDetailReader = async (endpointPath, url) => {
      if (url.endsWith('/issues/1')) {
        return { statusCode: 500, body: {} };
      }
      return okReader([])(endpointPath, url);
    };

    const result = await pass({
      dataDirectory,
      pjcode,
      read: reader,
      onItemFailed: () => undefined,
    });

    expect(result).toMatchObject({
      written: 1,
      failed: 1,
      stoppedByRateLimit: false,
    });
    expect(readDetail(dataDirectory, pjcode, 'todo-by-human', 'a')).toBeNull();
    expect(
      readDetail(dataDirectory, pjcode, 'todo-by-human', 'b'),
    ).not.toBeNull();
  });

  it.each([
    [1, 'one item'],
    [3, 'three items'],
  ])(
    'finishes the pass when %i item(s) have no updatedAt, fetching each once (%s)',
    async (itemCount) => {
      const items: ListItem[] = Array.from(
        { length: itemCount },
        (_, index) => ({
          projectItemId: `n${index}`,
          url: `https://github.com/o/r/issues/${index + 1}`,
          isPr: false,
          updatedAt: null,
        }),
      );
      writeList(dataDirectory, pjcode, 'todo-by-human', items);
      const bodyCalls = new Map<string, number>();
      const base = okReader([]);
      const reader: ConsoleItemDetailReader = async (endpointPath, url) => {
        if (endpointPath === CONSOLE_ITEM_DETAIL_ENDPOINTS.itemBody) {
          const count = (bodyCalls.get(url) ?? 0) + 1;
          bodyCalls.set(url, count);
          // Bounds a runaway loop so that a regression fails instead of hanging.
          if (count > 20) return { statusCode: 500, body: {} };
        }
        return base(endpointPath, url);
      };

      const result = await pass({
        dataDirectory,
        pjcode,
        read: reader,
      });

      expect(result).toMatchObject({ written: itemCount, failed: 0 });
      expect([...bodyCalls.values()]).toEqual(
        Array.from({ length: itemCount }, () => 1),
      );
    },
  );

  it.each([
    ['queued', 'todo-by-human'],
    ['prs', 'workflow-blocker'],
  ])(
    'moves the stored detail from tab %s to tab %s without fetching it again',
    async (fromTab, toTab) => {
      const item: ListItem = {
        projectItemId: 'a',
        url: 'https://github.com/o/r/issues/1',
        isPr: false,
        updatedAt: '2026-01-01T00:00:00Z',
      };
      writeList(dataDirectory, pjcode, fromTab, [item]);
      await pass({ dataDirectory, pjcode, read: okReader([]) });
      writeList(dataDirectory, pjcode, fromTab, []);
      writeList(dataDirectory, pjcode, toTab, [item]);
      const calls: Array<{ endpointPath: string; url: string }> = [];

      const result = await pass({
        dataDirectory,
        pjcode,
        read: okReader(calls),
      });

      expect(calls).toHaveLength(0);
      expect(result).toMatchObject({ written: 0, current: 1 });
      expect(detailFilesOf(dataDirectory, pjcode)).toEqual([`${toTab}/a.json`]);
      expect(readDetail(dataDirectory, pjcode, toTab, 'a')).not.toBeNull();
    },
  );

  it('deletes the stored detail of an item that left the board', async () => {
    writeList(dataDirectory, pjcode, 'todo-by-human', [
      {
        projectItemId: 'a',
        url: 'https://github.com/o/r/issues/1',
        isPr: false,
        updatedAt: '2026-01-01T00:00:00Z',
      },
      {
        projectItemId: 'gone',
        url: 'https://github.com/o/r/issues/2',
        isPr: false,
        updatedAt: '2026-01-01T00:00:00Z',
      },
    ]);
    await pass({ dataDirectory, pjcode, read: okReader([]) });
    writeList(dataDirectory, pjcode, 'todo-by-human', [
      {
        projectItemId: 'a',
        url: 'https://github.com/o/r/issues/1',
        isPr: false,
        updatedAt: '2026-01-01T00:00:00Z',
      },
    ]);

    await pass({ dataDirectory, pjcode, read: okReader([]) });

    expect(detailFilesOf(dataDirectory, pjcode)).toEqual([
      'todo-by-human/a.json',
    ]);
  });

  it('decides which items are current without reading the stored details again', async () => {
    writeList(dataDirectory, pjcode, 'todo-by-human', [
      {
        projectItemId: 'a',
        url: 'https://github.com/o/r/issues/1',
        isPr: false,
        updatedAt: '2026-01-01T00:00:00Z',
      },
    ]);
    await pass({ dataDirectory, pjcode, read: okReader([]) });
    fs.writeFileSync(
      consoleItemDetailFilePath(dataDirectory, pjcode, 'todo-by-human', 'a'),
      'not json',
    );
    const calls: Array<{ endpointPath: string; url: string }> = [];

    const result = await pass({
      dataDirectory,
      pjcode,
      read: okReader(calls),
    });

    expect(calls).toHaveLength(0);
    expect(result).toMatchObject({ written: 0, current: 1, failed: 0 });
  });

  const budgetRows: Array<[ApiQuota | null, boolean, number]> = [
    [{ core: 999, graphql: 5000 }, true, 0],
    [{ core: 5000, graphql: 499 }, true, 0],
    [{ core: 999, graphql: 499 }, true, 0],
    [null, true, 0],
    [{ core: 1000, graphql: 500 }, false, 1],
  ];

  it.each(budgetRows)(
    'stops before a fetch when the REST core and GraphQL budget is %p (stoppedByRateLimit %p, written %p)',
    async (remaining, stopped, written) => {
      writeList(dataDirectory, pjcode, 'todo-by-human', [
        {
          projectItemId: 'a',
          url: 'https://github.com/o/r/issues/1',
          isPr: false,
          updatedAt: '2026-01-01T00:00:00Z',
        },
      ]);
      const budgetUrls: string[] = [];
      const calls: Array<{ endpointPath: string; url: string }> = [];

      const result = await pass({
        dataDirectory,
        pjcode,
        read: okReader(calls),
        budget: async (url) => {
          budgetUrls.push(url);
          return remaining;
        },
      });

      expect(result).toMatchObject({
        written,
        stoppedByRateLimit: stopped,
      });
      expect(budgetUrls).toEqual(['https://github.com/o/r/issues/1']);
      expect(calls.length > 0).toBe(written > 0);
    },
  );

  it('resumes the pass on the next run once the core budget recovers', async () => {
    writeList(dataDirectory, pjcode, 'todo-by-human', [
      {
        projectItemId: 'a',
        url: 'https://github.com/o/r/issues/1',
        isPr: false,
        updatedAt: '2026-01-01T00:00:00Z',
      },
    ]);

    const limited = await pass({
      dataDirectory,
      pjcode,
      read: okReader([]),
      budget: async () => ({ core: 0, graphql: 5000 }),
    });
    const recovered = await pass({
      dataDirectory,
      pjcode,
      read: okReader([]),
      budget: async () => ({ core: 5000, graphql: 5000 }),
    });

    expect(limited).toMatchObject({ written: 0, stoppedByRateLimit: true });
    expect(recovered).toMatchObject({ written: 1, stoppedByRateLimit: false });
  });

  it('reports each failed item with its URL and the reason', async () => {
    writeList(dataDirectory, pjcode, 'todo-by-human', [
      {
        projectItemId: 'a',
        url: 'https://github.com/o/r/issues/1',
        isPr: false,
        updatedAt: '2026-01-02T00:00:00Z',
      },
      {
        projectItemId: 'b',
        url: 'https://github.com/o/r/issues/2',
        isPr: false,
        updatedAt: '2026-01-01T00:00:00Z',
      },
    ]);
    const reader: ConsoleItemDetailReader = async (endpointPath, url) => {
      if (url.endsWith('/issues/1')) {
        return { statusCode: 500, body: {} };
      }
      return okReader([])(endpointPath, url);
    };
    const failures: Array<{ url: string; message: string }> = [];

    await pass({
      dataDirectory,
      pjcode,
      read: reader,
      onItemFailed: (target, error) => {
        failures.push({
          url: target.url,
          message: error instanceof Error ? error.message : String(error),
        });
      },
    });

    expect(failures).toHaveLength(1);
    expect(failures[0]?.url).toBe('https://github.com/o/r/issues/1');
    expect(failures[0]?.message).toContain('returned 500');
  });
});

describe('writeConsoleItemDetailFiles backoff across passes', () => {
  let dataDirectory: string;
  const pjcode = 'acme';
  const url = 'https://github.com/o/r/issues/1';
  // Expected waits after each consecutive failure: doubling from one minute,
  // capped at one hour.
  const backoffDelays = [
    60_000, 120_000, 240_000, 480_000, 960_000, 1_920_000, 3_600_000,
  ];

  beforeEach(() => {
    dataDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'detail-backoff-'));
  });

  afterEach(() => {
    fs.rmSync(dataDirectory, { recursive: true, force: true });
  });

  const itemOf = (updatedAt: string | null): ListItem => ({
    projectItemId: 'a',
    url,
    isPr: false,
    updatedAt,
  });

  const failingReader =
    (counter: { itemBody: number }): ConsoleItemDetailReader =>
    async (endpointPath) => {
      if (endpointPath === CONSOLE_ITEM_DETAIL_ENDPOINTS.itemBody) {
        counter.itemBody += 1;
      }
      return { statusCode: 500, body: {} };
    };

  it('waits the doubling backoff, capped at one hour, between fetches of a failing item', async () => {
    writeList(dataDirectory, pjcode, 'todo-by-human', [
      itemOf('2026-01-01T00:00:00Z'),
    ]);
    const counter = { itemBody: 0 };
    let clock = 0;
    const options = () => ({
      dataDirectory,
      pjcode,
      read: failingReader(counter),
      now: () => clock,
      onItemFailed: () => undefined,
    });

    let expectedFetches = 0;
    for (const delay of backoffDelays) {
      expectedFetches += 1;
      await pass(options());
      expect(counter.itemBody).toBe(expectedFetches);
      clock += delay - 1;
      await pass(options());
      expect(counter.itemBody).toBe(expectedFetches);
      clock += 1;
    }
  });

  it('refetches a failing item at once when its updatedAt changes', async () => {
    writeList(dataDirectory, pjcode, 'todo-by-human', [
      itemOf('2026-01-01T00:00:00Z'),
    ]);
    const counter = { itemBody: 0 };
    let clock = 0;
    const options = () => ({
      dataDirectory,
      pjcode,
      read: failingReader(counter),
      now: () => clock,
      onItemFailed: () => undefined,
    });
    await pass(options());
    expect(counter.itemBody).toBe(1);

    clock += 1;
    writeList(dataDirectory, pjcode, 'todo-by-human', [
      itemOf('2026-01-02T00:00:00Z'),
    ]);
    await pass(options());

    expect(counter.itemBody).toBe(2);
  });

  it('fetches an item with no updatedAt once per backoff interval across passes', async () => {
    writeList(dataDirectory, pjcode, 'todo-by-human', [itemOf(null)]);
    const calls: Array<{ endpointPath: string; url: string }> = [];
    let clock = 0;
    const options = () => ({
      dataDirectory,
      pjcode,
      read: okReader(calls),
      now: () => clock,
    });
    const fetches = () =>
      calls.filter(
        (call) => call.endpointPath === CONSOLE_ITEM_DETAIL_ENDPOINTS.itemBody,
      ).length;

    await pass(options());
    expect(fetches()).toBe(1);
    clock += 1;
    await pass(options());
    expect(fetches()).toBe(1);
    clock += backoffDelays[0] ?? 0;
    await pass(options());
    expect(fetches()).toBe(2);
  });

  it('logs a failure once per failure streak, not on every pass', async () => {
    writeList(dataDirectory, pjcode, 'todo-by-human', [
      itemOf('2026-01-01T00:00:00Z'),
    ]);
    const counter = { itemBody: 0 };
    const failures: string[] = [];
    let clock = 0;
    const options = () => ({
      dataDirectory,
      pjcode,
      read: failingReader(counter),
      now: () => clock,
      onItemFailed: (target: ConsoleItemDetailTarget) => {
        failures.push(target.url);
      },
    });

    await pass(options());
    expect(failures).toHaveLength(1);
    clock += (backoffDelays[0] ?? 0) - 1;
    await pass(options());
    clock += 1;
    await pass(options());
    expect(counter.itemBody).toBe(2);
    expect(failures).toHaveLength(1);

    clock += 1;
    writeList(dataDirectory, pjcode, 'todo-by-human', [
      itemOf('2026-01-02T00:00:00Z'),
    ]);
    await pass(options());
    expect(failures).toHaveLength(2);
  });
});

describe('collectConsoleItemDetailTargets', () => {
  it('returns an item appearing in several tabs once', async () => {
    const dataDirectory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'detail-targets-'),
    );
    try {
      const item = {
        projectItemId: 'same',
        url: 'https://github.com/o/r/issues/1',
        isPr: false,
        updatedAt: '2026-01-01T00:00:00Z',
      };
      writeList(dataDirectory, 'acme', 'todo-by-human', [item]);
      writeList(dataDirectory, 'acme', 'queued', [item]);

      const targets = await collectConsoleItemDetailTargets(
        dataDirectory,
        'acme',
      );

      expect(targets.map((target) => target.projectItemId)).toEqual(['same']);
    } finally {
      fs.rmSync(dataDirectory, { recursive: true, force: true });
    }
  });
});

describe('writeConsoleItemDetailFiles at board scale', () => {
  it('writes 1,409 items of about 3.21 million characters and prints the event-loop stall and heap use', async () => {
    const dataDirectory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'detail-scale-'),
    );
    const pjcode = 'acme';
    const itemCount = 1409;
    const bodyLength = 2278;
    const tabs = ['todo-by-human', 'workflow-blocker', 'prs', 'queued'];
    try {
      const itemsByTab = new Map<string, ListItem[]>(
        tabs.map((tab) => [tab, []]),
      );
      for (let index = 0; index < itemCount; index += 1) {
        const tab = tabs[index % tabs.length] ?? tabs[0] ?? 'todo-by-human';
        itemsByTab.get(tab)?.push({
          projectItemId: `item-${index}`,
          url: `https://github.com/o/r/issues/${index + 1}`,
          isPr: false,
          updatedAt: `2026-01-01T00:${String(index % 60).padStart(2, '0')}:00Z`,
        });
      }
      for (const [tab, items] of itemsByTab) {
        writeList(dataDirectory, pjcode, tab, items);
      }
      const filler = 'x'.repeat(bodyLength);
      let peakHeapUsed = process.memoryUsage().heapUsed;
      const base = okReader([]);
      const fetchReader: ConsoleItemDetailReader = async (
        endpointPath,
        url,
      ) => {
        peakHeapUsed = Math.max(peakHeapUsed, process.memoryUsage().heapUsed);
        if (endpointPath === CONSOLE_ITEM_DETAIL_ENDPOINTS.itemBody) {
          return { statusCode: 200, body: { body: `${url}\n${filler}` } };
        }
        return base(endpointPath, url);
      };
      const histogram = monitorEventLoopDelay({ resolution: 1 });
      histogram.enable();
      const setImmediateSpy = jest.spyOn(global, 'setImmediate');

      const writeStartedAt = performance.now();
      const written = await pass({
        dataDirectory,
        pjcode,
        read: fetchReader,
      });
      const writeMs = performance.now() - writeStartedAt;
      const writeStallMs = histogram.max / 1e6;
      const yieldCount = setImmediateSpy.mock.calls.length;
      setImmediateSpy.mockRestore();
      histogram.reset();

      const listingStartedAt = performance.now();
      const listed = await collectConsoleItemDetailTargets(
        dataDirectory,
        pjcode,
      );
      const listingMs = performance.now() - listingStartedAt;
      const listingStallMs = histogram.max / 1e6;
      histogram.reset();

      const readOnlyCalls: Array<{ endpointPath: string; url: string }> = [];
      const readOnlyStartedAt = performance.now();
      const readOnly = await pass({
        dataDirectory,
        pjcode,
        read: okReader(readOnlyCalls),
      });
      const readOnlyMs = performance.now() - readOnlyStartedAt;
      const readOnlyStallMs = histogram.max / 1e6;
      histogram.disable();

      console.log(
        [
          `board items=${listed.length} bodyChars=${itemCount * bodyLength}`,
          `write pass: written=${written.written} ms=${writeMs.toFixed(0)} maxStallMs=${writeStallMs.toFixed(2)} setImmediateYields=${yieldCount}`,
          `listing: ms=${listingMs.toFixed(1)} maxStallMs=${listingStallMs.toFixed(2)}`,
          `read-only pass: current=${readOnly.current} fetches=${readOnlyCalls.length} ms=${readOnlyMs.toFixed(1)} maxStallMs=${readOnlyStallMs.toFixed(2)}`,
          `peakHeapUsedMB=${(peakHeapUsed / 1024 / 1024).toFixed(1)}`,
        ].join('\n'),
      );

      expect(written.written).toBe(itemCount);
      expect(listed).toHaveLength(itemCount);
      expect(yieldCount).toBeGreaterThanOrEqual(itemCount);
      expect(readOnly.current).toBe(itemCount);
      expect(readOnlyCalls).toHaveLength(0);
    } finally {
      fs.rmSync(dataDirectory, { recursive: true, force: true });
    }
  });
});
