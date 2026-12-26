import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { ConsoleProjectItem } from '../../domain/consoleProjectItem';
import { createNodeFsConsoleDurableFileSystem } from './nodeFsConsoleDurableFileSystem';
import { createNodeFsConsoleProjectItemRecordRepository } from './nodeFsConsoleProjectItemRecordRepository';
import { ConsoleV2InvalidProjectCodeError } from './consoleV2ProjectStorePath';

describe('nodeFsConsoleProjectItemRecordRepository integration', () => {
  let temporaryDirectory: string;

  beforeEach(async () => {
    temporaryDirectory = await mkdtemp(
      path.join(os.tmpdir(), 'console-v2-project-items-'),
    );
  });

  afterEach(async () => {
    await rm(temporaryDirectory, { recursive: true, force: true });
  });

  it('round-trips through the real file system after a restart', async () => {
    const projectItems: ConsoleProjectItem[] = [
      {
        projectItemId: 'item-1',
        kind: 'Issue',
        number: 1,
        title: 'Issue',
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
      },
    ];
    const firstRepository = createNodeFsConsoleProjectItemRecordRepository({
      baseDirectory: temporaryDirectory,
      fileSystem: createNodeFsConsoleDurableFileSystem(),
    });

    await firstRepository.save('UMINO-1', projectItems);

    const secondRepository = createNodeFsConsoleProjectItemRecordRepository({
      baseDirectory: temporaryDirectory,
      fileSystem: createNodeFsConsoleDurableFileSystem(),
    });
    await expect(secondRepository.load('UMINO-1')).resolves.toEqual(
      projectItems,
    );
  });

  it('rejects invalid project codes', async () => {
    const repository = createNodeFsConsoleProjectItemRecordRepository({
      baseDirectory: temporaryDirectory,
      fileSystem: createNodeFsConsoleDurableFileSystem(),
    });

    await expect(repository.load('../x')).rejects.toBeInstanceOf(
      ConsoleV2InvalidProjectCodeError,
    );
  });
});
