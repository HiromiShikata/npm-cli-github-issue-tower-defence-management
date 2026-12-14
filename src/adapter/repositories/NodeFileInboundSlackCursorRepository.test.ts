import fs from 'fs';
import os from 'os';
import path from 'path';
import { NodeFileInboundSlackCursorRepository } from './NodeFileInboundSlackCursorRepository';
describe('NodeFileInboundSlackCursorRepository', () => {
  it('reads missing as empty and persists cursors', async () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'cursor-'));
    try {
      const r = new NodeFileInboundSlackCursorRepository(
        path.join(d, 'cursor.json'),
      );
      expect(await r.read()).toEqual({});
      await r.write({ C1: '2' });
      expect(await r.read()).toEqual({ C1: '2' });
    } finally {
      fs.rmSync(d, { recursive: true, force: true });
    }
  });
});
