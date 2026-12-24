import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { ConsoleChangeLog } from '../../domain/consoleChangeLog';
import { createNodeFsConsoleDurableFileSystem } from './nodeFsConsoleDurableFileSystem';
import { createNodeFsConsoleChangeLogRepository } from './nodeFsConsoleChangeLogRepository';
import { ConsoleV2InvalidProjectCodeError } from './consoleV2ProjectStorePath';

describe('nodeFsConsoleChangeLogRepository integration', () => {
  let temporaryDirectory: string;

  beforeEach(async () => {
    temporaryDirectory = await mkdtemp(
      path.join(os.tmpdir(), 'console-v2-change-log-'),
    );
  });

  afterEach(async () => {
    await rm(temporaryDirectory, { recursive: true, force: true });
  });

  it('round-trips through the real file system after a restart', async () => {
    const log: ConsoleChangeLog = {
      projectCode: 'UMINO-1',
      retainedEntryLimit: 2,
      latestRevision: 1,
      entries: [
        {
          revision: 1,
          change: {
            kind: 'delete',
            projectItemId: 'item-1',
          },
        },
      ],
    };
    const firstRepository = createNodeFsConsoleChangeLogRepository({
      baseDirectory: temporaryDirectory,
      fileSystem: createNodeFsConsoleDurableFileSystem(),
    });

    await firstRepository.save(log);

    const secondRepository = createNodeFsConsoleChangeLogRepository({
      baseDirectory: temporaryDirectory,
      fileSystem: createNodeFsConsoleDurableFileSystem(),
    });
    await expect(secondRepository.load('UMINO-1')).resolves.toEqual(log);
  });

  it('rejects invalid project codes', async () => {
    const repository = createNodeFsConsoleChangeLogRepository({
      baseDirectory: temporaryDirectory,
      fileSystem: createNodeFsConsoleDurableFileSystem(),
    });

    await expect(repository.load('../x')).rejects.toBeInstanceOf(
      ConsoleV2InvalidProjectCodeError,
    );
  });
});
