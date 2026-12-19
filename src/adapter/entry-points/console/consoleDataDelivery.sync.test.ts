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
});
