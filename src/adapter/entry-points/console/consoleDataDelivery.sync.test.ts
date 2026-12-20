import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  buildConsoleDataResponse,
  parseConsoleDataRoute,
  type ConsoleDataRoute,
} from './consoleDataDelivery';

describe('console sync route', () => {
  it('parses the project sync route', () => {
    expect(parseConsoleDataRoute('/projects/acme/sync.json')).toEqual({
      kind: 'sync',
      pjcode: 'acme',
    });
  });

  it('returns the sync payload when the file exists and 404 otherwise', () => {
    const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'console-sync-'));
    try {
      const payload = { schemaVersion: 1, pjcode: 'acme', details: [] };
      fs.mkdirSync(path.join(baseDir, 'acme'), { recursive: true });
      fs.writeFileSync(
        path.join(baseDir, 'acme', 'sync.json'),
        JSON.stringify(payload),
      );

      const found = buildConsoleDataResponse(baseDir, {
        kind: 'sync',
        pjcode: 'acme',
      } satisfies ConsoleDataRoute);
      expect(found.statusCode).toBe(200);
      expect(JSON.parse(found.body)).toEqual(payload);

      const missing = buildConsoleDataResponse(baseDir, {
        kind: 'sync',
        pjcode: 'missing',
      } satisfies ConsoleDataRoute);
      expect(missing.statusCode).toBe(404);
    } finally {
      fs.rmSync(baseDir, { recursive: true, force: true });
    }
  });

  it('returns a delta for sinceRevision and a full payload without it', () => {
    const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'console-sync-'));
    try {
      const payload = {
        schemaVersion: 1,
        pjcode: 'acme',
        syncedAt: '2026-12-19T00:00:00.000Z',
        revision: 6,
        sinceRevision: null,
        lists: { prs: { items: [] } },
        details: [
          { projectItemId: 'A', revision: 1 },
          { projectItemId: 'B', revision: 6 },
        ],
        detailProjectItemIds: ['A', 'B'],
        completeness: { itemCount: 2, commentsCompleteCount: 2 },
      };
      fs.mkdirSync(path.join(baseDir, 'acme'), { recursive: true });
      fs.writeFileSync(
        path.join(baseDir, 'acme', 'sync.json'),
        JSON.stringify(payload),
      );

      const found = buildConsoleDataResponse(baseDir, {
        kind: 'sync',
        pjcode: 'acme',
        sinceRevision: 6,
      } satisfies ConsoleDataRoute);
      expect(found.statusCode).toBe(200);
      expect(JSON.parse(found.body)).toMatchObject({
        revision: 6,
        sinceRevision: 6,
        details: [],
        detailProjectItemIds: ['A', 'B'],
      });

      const full = buildConsoleDataResponse(baseDir, {
        kind: 'sync',
        pjcode: 'acme',
        sinceRevision: null,
      } satisfies ConsoleDataRoute);
      expect(full.statusCode).toBe(200);
      expect(JSON.parse(full.body)).toEqual({
        ...payload,
        syncTag: '6:no-timer',
      });

      const malformed = {
        ...payload,
        revision: '6',
      };
      fs.writeFileSync(
        path.join(baseDir, 'acme', 'sync.json'),
        JSON.stringify(malformed),
      );
      const malformedResponse = buildConsoleDataResponse(baseDir, {
        kind: 'sync',
        pjcode: 'acme',
        sinceRevision: 3,
      } satisfies ConsoleDataRoute);
      expect(JSON.parse(malformedResponse.body)).toEqual(malformed);

      const missing = buildConsoleDataResponse(baseDir, {
        kind: 'sync',
        pjcode: 'missing',
        sinceRevision: null,
      } satisfies ConsoleDataRoute);
      expect(missing.statusCode).toBe(404);
      expect(missing.body).toBe('Not Found');
    } finally {
      fs.rmSync(baseDir, { recursive: true, force: true });
    }
  });
});

describe('console sync tags', () => {
  it.each([
    { query: undefined, expected: { kind: 'sync', pjcode: 'acme' } },
    {
      query: new URLSearchParams('since=3'),
      expected: { kind: 'sync', pjcode: 'acme', sinceRevision: 3 },
    },
    {
      query: new URLSearchParams('since=abc'),
      expected: { kind: 'sync', pjcode: 'acme' },
    },
    {
      query: new URLSearchParams('since=-1'),
      expected: { kind: 'sync', pjcode: 'acme' },
    },
    {
      query: new URLSearchParams('since=1.5'),
      expected: { kind: 'sync', pjcode: 'acme' },
    },
    {
      query: new URLSearchParams('since='),
      expected: { kind: 'sync', pjcode: 'acme' },
    },
  ])('parses the optional since revision', ({ query, expected }) => {
    expect(parseConsoleDataRoute('/projects/acme/sync.json', query)).toEqual(
      expected,
    );
  });

  it('serves tagged full and delta payloads and returns 304 only for a matching tag', () => {
    const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'console-sync-tag-'));
    try {
      const payload = {
        schemaVersion: 1,
        pjcode: 'acme',
        syncedAt: '2026-12-19T00:00:00.000Z',
        revision: 3,
        sinceRevision: null,
        lists: {},
        details: [
          { projectItemId: 'old', revision: 2 },
          { projectItemId: 'new', revision: 3 },
        ],
        detailProjectItemIds: ['old', 'new'],
        completeness: { itemCount: 2, commentsCompleteCount: 2 },
      };
      fs.mkdirSync(path.join(baseDir, 'acme'), { recursive: true });
      fs.writeFileSync(
        path.join(baseDir, 'acme', 'sync.json'),
        JSON.stringify(payload),
      );

      const full = buildConsoleDataResponse(baseDir, {
        kind: 'sync',
        pjcode: 'acme',
      });
      expect(full.statusCode).toBe(200);
      expect(JSON.parse(full.body)).toEqual({
        ...payload,
        syncTag: '3:no-timer',
      });

      const delta = buildConsoleDataResponse(
        baseDir,
        { kind: 'sync', pjcode: 'acme', sinceRevision: 2 },
        null,
      );
      expect(JSON.parse(delta.body)).toMatchObject({
        revision: 3,
        sinceRevision: 2,
        details: [{ projectItemId: 'new', revision: 3 }],
        syncTag: '3:no-timer',
      });

      const unchanged = buildConsoleDataResponse(
        baseDir,
        { kind: 'sync', pjcode: 'acme', sinceRevision: 3 },
        '3:no-timer',
      );
      expect(unchanged).toEqual({
        statusCode: 304,
        contentType: 'application/json; charset=utf-8',
        body: '',
        entityTag: '"3:no-timer"',
      });

      const stale = buildConsoleDataResponse(
        baseDir,
        { kind: 'sync', pjcode: 'acme', sinceRevision: 3 },
        '2:no-timer',
      );
      expect(stale.statusCode).toBe(200);
      expect(JSON.parse(stale.body)).toMatchObject({
        revision: 3,
        syncTag: '3:no-timer',
      });
    } finally {
      fs.rmSync(baseDir, { recursive: true, force: true });
    }
  });

  it('changes the tag when the timer changes and leaves non-console sync JSON unchanged', () => {
    const baseDir = fs.mkdtempSync(
      path.join(os.tmpdir(), 'console-sync-timer-'),
    );
    try {
      fs.mkdirSync(path.join(baseDir, 'acme'), { recursive: true });
      fs.writeFileSync(
        path.join(baseDir, 'acme', 'sync.json'),
        JSON.stringify({ revision: 4, details: [] }),
      );
      const ordinary = buildConsoleDataResponse(
        baseDir,
        { kind: 'sync', pjcode: 'acme', sinceRevision: 4 },
        '4:no-timer',
      );
      expect(ordinary.statusCode).toBe(200);
      expect(JSON.parse(ordinary.body)).toEqual({ revision: 4, details: [] });

      fs.writeFileSync(
        path.join(baseDir, 'acme', 'sync.json'),
        JSON.stringify({
          schemaVersion: 1,
          pjcode: 'acme',
          syncedAt: '2026-12-19T00:00:00.000Z',
          revision: 4,
          sinceRevision: null,
          lists: {},
          details: [],
          detailProjectItemIds: [],
          completeness: { itemCount: 0, commentsCompleteCount: 0 },
        }),
      );
      fs.writeFileSync(
        path.join(baseDir, 'acme', 'timer.json'),
        JSON.stringify({
          startedAt: '2026-12-19T01:00:00.000Z',
          durationSeconds: 60,
        }),
      );
      const changed = buildConsoleDataResponse(
        baseDir,
        { kind: 'sync', pjcode: 'acme', sinceRevision: 4 },
        '4:no-timer',
      );
      expect(changed.statusCode).toBe(200);
      expect(JSON.parse(changed.body)).toMatchObject({
        syncTag: '4:2026-12-19T01:00:00.000Z/60',
      });
    } finally {
      fs.rmSync(baseDir, { recursive: true, force: true });
    }
  });
});
