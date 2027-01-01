import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import {
  CONSOLE_ITEM_DETAIL_ENDPOINTS,
  collectConsoleItemDetailTargets,
  consoleItemDetailFilePath,
  consoleItemDetailPayloadKey,
  writeConsoleItemDetailFiles,
  type ConsoleItemDetailReader,
} from './consoleItemDetailWriter';

type ListItem = {
  projectItemId: string;
  url: string;
  isPr: boolean;
  updatedAt: string;
};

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

    const result = await writeConsoleItemDetailFiles({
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

    await writeConsoleItemDetailFiles({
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

    await writeConsoleItemDetailFiles({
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
    await writeConsoleItemDetailFiles({
      dataDirectory,
      pjcode,
      read: okReader([]),
    });
    const calls: Array<{ endpointPath: string; url: string }> = [];

    const second = await writeConsoleItemDetailFiles({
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
    await writeConsoleItemDetailFiles({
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

    const result = await writeConsoleItemDetailFiles({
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

    const result = await writeConsoleItemDetailFiles({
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

    const first = await writeConsoleItemDetailFiles({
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
    const second = await writeConsoleItemDetailFiles({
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

    await writeConsoleItemDetailFiles({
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

    const result = await writeConsoleItemDetailFiles({
      dataDirectory,
      pjcode,
      read: reader,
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
});

describe('collectConsoleItemDetailTargets', () => {
  it('returns an item appearing in several tabs once', () => {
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

      const targets = collectConsoleItemDetailTargets(dataDirectory, 'acme');

      expect(targets.map((target) => target.projectItemId)).toEqual(['same']);
    } finally {
      fs.rmSync(dataDirectory, { recursive: true, force: true });
    }
  });
});
