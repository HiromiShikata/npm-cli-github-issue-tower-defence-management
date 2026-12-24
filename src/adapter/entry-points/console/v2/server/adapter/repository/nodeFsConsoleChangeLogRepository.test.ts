import type { ConsoleChangeLog } from '../../domain/consoleChangeLog';
import {
  consoleChangeLogAppend,
  consoleChangeLogReadAfter,
} from '../../domain/consoleChangeLog';
import type { ConsoleV2DurableFileSystem } from './consoleV2DurableFileSystem';
import { ConsoleV2InvalidProjectCodeError } from './consoleV2ProjectStorePath';
import { ConsoleV2StoredRecordError } from './consoleV2StoredRecord';
import { createNodeFsConsoleChangeLogRepository } from './nodeFsConsoleChangeLogRepository';

const projectItem = {
  projectItemId: 'item-1',
  kind: 'Issue' as const,
  number: 1,
  title: 'Title',
  status: 'Todo',
  storyOptionId: null,
  agent: null,
  nextActionDate: null,
  nextActionHour: null,
  updatedAt: '2026-12-24T00:00:00.000Z',
  isClosed: false,
  assigneeLogins: [],
  dependedIssueUrls: [],
  statusLabelTargetStatus: null,
  hasStatusLabelMismatch: false,
};

const initialLog: ConsoleChangeLog = {
  projectCode: 'UMINO-1',
  retainedEntryLimit: 2,
  latestRevision: 1,
  entries: [
    {
      revision: 1,
      change: {
        kind: 'upsert',
        projectItem,
      },
    },
  ],
};

const createFileSystem = (
  readTextIfExists: ConsoleV2DurableFileSystem['readTextIfExists'],
) => {
  const calls: string[] = [];
  const fileSystem: ConsoleV2DurableFileSystem = {
    ensureDirectory: async (directoryPath) =>
      calls.push(`ensure:${directoryPath}`),
    readTextIfExists,
    writeText: async (filePath, text) =>
      calls.push(`write:${filePath}:${text}`),
    syncFile: async (filePath) => calls.push(`sync-file:${filePath}`),
    renameFile: async (fromPath, toPath) =>
      calls.push(`rename:${fromPath}:${toPath}`),
    syncDirectory: async (directoryPath) =>
      calls.push(`sync-directory:${directoryPath}`),
  };
  return { fileSystem, calls };
};

describe('createNodeFsConsoleChangeLogRepository', () => {
  it('saves and loads a change log with durable writes', async () => {
    let storedText: string | undefined;
    const savingFileSystem = createFileSystem(async () => storedText);
    savingFileSystem.fileSystem.writeText = async (_filePath, text) => {
      storedText = text;
      savingFileSystem.calls.push(`write:${text}`);
    };
    const repository = createNodeFsConsoleChangeLogRepository({
      baseDirectory: '/base',
      fileSystem: savingFileSystem.fileSystem,
    });

    await repository.save(initialLog);
    expect(savingFileSystem.calls.map((call) => call.split(':')[0])).toEqual([
      'ensure',
      'write',
      'sync-file',
      'rename',
      'sync-directory',
    ]);
    expect(
      await createNodeFsConsoleChangeLogRepository({
        baseDirectory: '/base',
        fileSystem: createFileSystem(async () => storedText).fileSystem,
      }).load('UMINO-1'),
    ).toEqual(initialLog);
  });

  it('persists story changes unchanged', async () => {
    const log: ConsoleChangeLog = {
      ...initialLog,
      latestRevision: 3,
      entries: [
        {
          revision: 2,
          change: {
            kind: 'upsertStory',
            story: {
              storyOptionId: 'story-1',
              name: 'Story',
              color: 'RED',
              description: 'Description',
              order: 0,
            },
          },
        },
        {
          revision: 3,
          change: { kind: 'deleteStory', storyOptionId: 'story-2' },
        },
      ],
    };
    let storedText = JSON.stringify(log);
    const repository = createNodeFsConsoleChangeLogRepository({
      baseDirectory: '/base',
      fileSystem: createFileSystem(async () => storedText).fileSystem,
    });
    await repository.save(log);
    storedText = JSON.stringify(log);
    await expect(repository.load('UMINO-1')).resolves.toEqual(log);
  });

  it('preserves retention and resume behavior after a round trip', async () => {
    const trimmedLog = consoleChangeLogAppend(initialLog, [
      { kind: 'delete', projectItemId: 'item-2' },
      {
        kind: 'upsert',
        projectItem,
      },
    ]);
    let storedText = JSON.stringify(trimmedLog);
    const repository = createNodeFsConsoleChangeLogRepository({
      baseDirectory: '/base',
      fileSystem: createFileSystem(async () => storedText).fileSystem,
    });

    await repository.save(trimmedLog);
    storedText = JSON.stringify(trimmedLog);
    const reloadedLog = await repository.load('UMINO-1');

    expect(reloadedLog).toEqual(trimmedLog);
    if (reloadedLog === undefined) {
      throw new Error('reloaded change log must exist');
    }
    expect(consoleChangeLogReadAfter(reloadedLog, 0)).toEqual({
      kind: 'fullResyncRequired',
      latestRevision: 3,
      reason: 'cursorOlderThanRetainedRange',
    });
    expect(consoleChangeLogReadAfter(reloadedLog, 2)).toEqual({
      kind: 'changes',
      latestRevision: 3,
      entries: trimmedLog.entries.filter((entry) => entry.revision > 2),
    });
  });

  it('returns undefined for a missing file', async () => {
    const repository = createNodeFsConsoleChangeLogRepository({
      baseDirectory: '/base',
      fileSystem: createFileSystem(async () => undefined).fileSystem,
    });

    await expect(repository.load('UMINO-1')).resolves.toBeUndefined();
  });

  it('maps invalid JSON, schema mismatch, and project mismatch to stored record errors', async () => {
    const cases = [
      '{',
      JSON.stringify({ projectCode: 'UMINO-1' }),
      JSON.stringify({ ...initialLog, projectCode: 'OTHER' }),
    ];

    for (const text of cases) {
      const repository = createNodeFsConsoleChangeLogRepository({
        baseDirectory: '/base',
        fileSystem: createFileSystem(async () => text).fileSystem,
      });
      await expect(repository.load('UMINO-1')).rejects.toBeInstanceOf(
        ConsoleV2StoredRecordError,
      );
    }
  });

  it('propagates non-ENOENT read errors', async () => {
    const readError = Object.assign(new Error('permission denied'), {
      code: 'EACCES',
    });
    const repository = createNodeFsConsoleChangeLogRepository({
      baseDirectory: '/base',
      fileSystem: createFileSystem(async () => {
        throw readError;
      }).fileSystem,
    });

    await expect(repository.load('UMINO-1')).rejects.toBe(readError);
  });

  it('rejects invalid project codes without calling the file system', async () => {
    const { fileSystem, calls } = createFileSystem(async () => undefined);
    const repository = createNodeFsConsoleChangeLogRepository({
      baseDirectory: '/base',
      fileSystem,
    });

    await expect(repository.load('../x')).rejects.toBeInstanceOf(
      ConsoleV2InvalidProjectCodeError,
    );
    expect(calls).toEqual([]);
  });
});
