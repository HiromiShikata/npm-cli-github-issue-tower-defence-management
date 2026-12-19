import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  buildConsoleDataResponse,
  parseConsoleDataRoute,
  type ConsoleDataRoute,
} from './consoleDataDelivery';

describe('console sync route', () => {
  it.each([
    { query: undefined, sinceRevision: null },
    { query: new URLSearchParams('since=abc'), sinceRevision: null },
    { query: new URLSearchParams('since=-1'), sinceRevision: null },
    { query: new URLSearchParams('since=1.5'), sinceRevision: null },
    { query: new URLSearchParams('since='), sinceRevision: null },
    { query: new URLSearchParams('since=3'), sinceRevision: 3 },
  ])(
    'parses sinceRevision $sinceRevision from the project sync route',
    ({ query, sinceRevision }) => {
      expect(parseConsoleDataRoute('/projects/acme/sync.json', query)).toEqual({
        kind: 'sync',
        pjcode: 'acme',
        sinceRevision,
      });
    },
  );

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
      expect(JSON.parse(full.body)).toEqual(payload);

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
