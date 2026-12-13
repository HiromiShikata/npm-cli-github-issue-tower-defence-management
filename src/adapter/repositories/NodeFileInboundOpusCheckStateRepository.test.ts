import fs from 'fs';
import os from 'os';
import path from 'path';
import { NodeFileInboundOpusCheckStateRepository } from './NodeFileInboundOpusCheckStateRepository';
describe('NodeFileInboundOpusCheckStateRepository', () => {
  it('reads missing as null and persists state', async () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'opus-'));
    try {
      const r = new NodeFileInboundOpusCheckStateRepository(
        path.join(d, 'state.json'),
      );
      expect(await r.read()).toBeNull();
      const state = {
        startedAtIso: '2026-12-13T00:00:00.000Z',
        checksCompleted: 0,
        lastCheckedAtIso: null,
        nextDueAtIso: '2026-12-13T01:00:00.000Z',
        stable: false,
        lastFailureAtIso: null,
        totalInputTokens: 0,
        totalOutputTokens: 0,
      };
      await r.write(state);
      expect(await r.read()).toEqual(state);
    } finally {
      fs.rmSync(d, { recursive: true, force: true });
    }
  });
});
