import fs from 'fs';
import os from 'os';
import path from 'path';
import { NodeFileInboundWakeStateRepository } from './NodeFileInboundWakeStateRepository';
describe('NodeFileInboundWakeStateRepository', () => {
  it('round trips and concatenates pending entries', async () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'wake-'));
    try {
      const r = new NodeFileInboundWakeStateRepository(
        path.join(d, 'state.json'),
      );
      const a = {
        issueUrl: 'https://github.com/example-org/example-tasks/issues/1',
        recordedAtIso: '2026-12-13T00:00:00.000Z',
      };
      await r.appendPending([a]);
      await r.appendPending([
        {
          ...a,
          issueUrl: 'https://github.com/example-org/example-tasks/issues/2',
        },
      ]);
      expect(await r.readPending()).toHaveLength(2);
      await r.writePending([a]);
      expect(await r.readPending()).toEqual([a]);
    } finally {
      fs.rmSync(d, { recursive: true, force: true });
    }
  });

  it('keeps every entry from concurrent appendPending calls', async () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'wake-concurrent-'));
    try {
      const r = new NodeFileInboundWakeStateRepository(
        path.join(d, 'state.json'),
      );
      const entries = Array.from({ length: 20 }, (_, index) => ({
        issueUrl: `https://github.com/example-org/example-tasks/issues/${index}`,
        recordedAtIso: '2026-12-13T00:00:00.000Z',
      }));
      await Promise.all(entries.map((entry) => r.appendPending([entry])));
      const pendingEntries = await r.readPending();
      expect(pendingEntries).toHaveLength(entries.length);
      expect(
        [...pendingEntries].sort((left, right) =>
          left.issueUrl.localeCompare(right.issueUrl),
        ),
      ).toEqual(
        [...entries].sort((left, right) =>
          left.issueUrl.localeCompare(right.issueUrl),
        ),
      );
    } finally {
      fs.rmSync(d, { recursive: true, force: true });
    }
  });
});
