import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { ConsoleStory } from '../../domain/consoleStory';
import { createNodeFsConsoleDurableFileSystem } from './nodeFsConsoleDurableFileSystem';
import { createNodeFsConsoleStoryRecordRepository } from './nodeFsConsoleStoryRecordRepository';

describe('nodeFsConsoleStoryRecordRepository integration', () => {
  let temporaryDirectory: string;

  beforeEach(async () => {
    temporaryDirectory = await mkdtemp(
      path.join(os.tmpdir(), 'console-v2-stories-'),
    );
  });

  afterEach(async () => {
    await rm(temporaryDirectory, { recursive: true, force: true });
  });

  it('returns undefined for an unknown project and round-trips through the real file system', async () => {
    const repository = createNodeFsConsoleStoryRecordRepository({
      baseDirectory: temporaryDirectory,
      fileSystem: createNodeFsConsoleDurableFileSystem(),
    });
    await expect(repository.load('UMINO-1')).resolves.toBeUndefined();

    const stories: ConsoleStory[] = [
      {
        storyOptionId: 'story-1',
        name: 'First',
        color: 'RED',
        description: 'First',
        order: 0,
      },
    ];
    await repository.save('UMINO-1', stories);
    await expect(
      createNodeFsConsoleStoryRecordRepository({
        baseDirectory: temporaryDirectory,
        fileSystem: createNodeFsConsoleDurableFileSystem(),
      }).load('UMINO-1'),
    ).resolves.toEqual(stories);
  });
});
