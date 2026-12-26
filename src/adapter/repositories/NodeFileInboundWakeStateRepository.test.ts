import fs from 'fs';
import os from 'os';
import path from 'path';
import { NodeFileInboundWakeStateRepository } from './NodeFileInboundWakeStateRepository';
describe('NodeFileInboundWakeStateRepository', () => {
  const createTemporaryStateDirectory = async (prefix: string) =>
    fs.promises.mkdtemp(path.join(os.tmpdir(), prefix));

  const removeTemporaryStateDirectory = async (directoryPath: string) =>
    fs.promises.rm(directoryPath, { recursive: true, force: true });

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

  it('updatePending removes matching keys, replaces matching keys, and keeps other entries in order', async () => {
    const directoryPath = await createTemporaryStateDirectory('wake-update-');
    try {
      const stateFilePath = path.join(directoryPath, 'state.json');
      const repository = new NodeFileInboundWakeStateRepository(stateFilePath);
      const firstEntry = {
        issueUrl: 'https://github.com/example-org/example-tasks/issues/1',
        recordedAtIso: '2026-12-13T00:00:00.000Z',
      };
      const removedEntry = {
        issueUrl: 'https://github.com/example-org/example-tasks/issues/2',
        recordedAtIso: '2026-12-13T00:00:00.000Z',
      };
      const otherEntry = {
        issueUrl: 'https://github.com/example-org/example-tasks/issues/3',
        recordedAtIso: '2026-12-13T00:00:00.000Z',
      };
      await fs.promises.writeFile(
        stateFilePath,
        JSON.stringify({ pending: [firstEntry, removedEntry, otherEntry] }),
      );

      await repository.updatePending({
        remove: [removedEntry],
        replace: [{ ...firstEntry, heldInPreparation: true }],
      });

      expect(await repository.readPending()).toEqual([
        { ...firstEntry, heldInPreparation: true },
        otherEntry,
      ]);
    } finally {
      await removeTemporaryStateDirectory(directoryPath);
    }
  });

  it('updatePending keeps an entry appended while it waits for the file lock', async () => {
    const directoryPath = await createTemporaryStateDirectory(
      'wake-update-contention-',
    );
    try {
      const stateFilePath = path.join(directoryPath, 'state.json');
      const repository = new NodeFileInboundWakeStateRepository(stateFilePath);
      const removedEntry = {
        issueUrl: 'https://github.com/example-org/example-tasks/issues/1',
        recordedAtIso: '2026-12-13T00:00:00.000Z',
      };
      const retainedEntry = {
        issueUrl: 'https://github.com/example-org/example-tasks/issues/2',
        recordedAtIso: '2026-12-13T00:00:00.000Z',
      };
      const appendedEntry = {
        issueUrl: 'https://github.com/example-org/example-tasks/issues/3',
        recordedAtIso: '2026-12-13T00:00:00.000Z',
      };
      await fs.promises.writeFile(
        stateFilePath,
        JSON.stringify({ pending: [removedEntry, retainedEntry] }),
      );

      await Promise.all([
        repository.updatePending({ remove: [removedEntry], replace: [] }),
        repository.appendPending([appendedEntry]),
      ]);

      const pendingEntries = await repository.readPending();
      expect(
        pendingEntries
          .sort((left, right) => left.issueUrl.localeCompare(right.issueUrl))
          .map((entry) => entry.issueUrl),
      ).toEqual(
        [retainedEntry, appendedEntry]
          .sort((left, right) => left.issueUrl.localeCompare(right.issueUrl))
          .map((entry) => entry.issueUrl),
      );
    } finally {
      await removeTemporaryStateDirectory(directoryPath);
    }
  });

  it('propagates an update error and releases the lock', async () => {
    const directoryPath = await createTemporaryStateDirectory('wake-error-');
    try {
      const stateFilePath = path.join(directoryPath, 'state.json');
      const lockPath = `${stateFilePath}.lock`;
      const repository = new NodeFileInboundWakeStateRepository(stateFilePath);
      await fs.promises.writeFile(
        stateFilePath,
        JSON.stringify({ pending: 'invalid' }),
      );

      await expect(
        repository.appendPending([
          {
            issueUrl: 'https://github.com/example-org/example-tasks/issues/3',
            recordedAtIso: '2026-12-13T00:00:00.000Z',
          },
        ]),
      ).rejects.toThrow('inbound wake state has an unexpected shape');
      expect(fs.existsSync(lockPath)).toBe(false);

      await fs.promises.writeFile(
        stateFilePath,
        JSON.stringify({ pending: [] }),
      );
      await repository.appendPending([
        {
          issueUrl: 'https://github.com/example-org/example-tasks/issues/3',
          recordedAtIso: '2026-12-13T00:00:00.000Z',
        },
      ]);

      expect(fs.existsSync(lockPath)).toBe(false);
      expect(await repository.readPending()).toHaveLength(1);
    } finally {
      await removeTemporaryStateDirectory(directoryPath);
    }
  });

  it('removes a stale lock and stores the pending entry', async () => {
    const directoryPath = await createTemporaryStateDirectory('wake-stale-');
    try {
      const stateFilePath = path.join(directoryPath, 'state.json');
      const lockPath = `${stateFilePath}.lock`;
      const repository = new NodeFileInboundWakeStateRepository(stateFilePath);
      await fs.promises.mkdir(lockPath);
      const staleTime = new Date(Date.now() - 31000);
      await fs.promises.utimes(lockPath, staleTime, staleTime);

      await repository.appendPending([
        {
          issueUrl: 'https://github.com/example-org/example-tasks/issues/4',
          recordedAtIso: '2026-12-13T00:00:00.000Z',
        },
      ]);

      expect(await repository.readPending()).toEqual([
        {
          issueUrl: 'https://github.com/example-org/example-tasks/issues/4',
          recordedAtIso: '2026-12-13T00:00:00.000Z',
        },
      ]);
      expect(fs.existsSync(lockPath)).toBe(false);
    } finally {
      await removeTemporaryStateDirectory(directoryPath);
    }
  });

  it('rejects when a fresh lock remains held and preserves pending state', async () => {
    const directoryPath =
      await createTemporaryStateDirectory('wake-contention-');
    try {
      const stateFilePath = path.join(directoryPath, 'state.json');
      const lockPath = `${stateFilePath}.lock`;
      const repository = new NodeFileInboundWakeStateRepository(stateFilePath);
      const existingEntry = {
        issueUrl: 'https://github.com/example-org/example-tasks/issues/5',
        recordedAtIso: '2026-12-13T00:00:00.000Z',
      };
      await fs.promises.writeFile(
        stateFilePath,
        JSON.stringify({ pending: [existingEntry] }),
      );
      await fs.promises.mkdir(lockPath);

      await expect(
        repository.appendPending([
          {
            issueUrl: 'https://github.com/example-org/example-tasks/issues/6',
            recordedAtIso: '2026-12-13T00:00:00.000Z',
          },
        ]),
      ).rejects.toThrow('could not acquire inbound wake state lock');

      expect(await repository.readPending()).toEqual([existingEntry]);
      expect(fs.existsSync(lockPath)).toBe(true);
    } finally {
      await removeTemporaryStateDirectory(directoryPath);
    }
  }, 15000);
});
