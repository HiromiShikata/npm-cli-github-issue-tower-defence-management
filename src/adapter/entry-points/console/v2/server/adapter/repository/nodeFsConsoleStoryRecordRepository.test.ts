import type { ConsoleStory } from '../../domain/consoleStory';
import type { ConsoleV2DurableFileSystem } from './consoleV2DurableFileSystem';
import { ConsoleV2InvalidProjectCodeError } from './consoleV2ProjectStorePath';
import { createNodeFsConsoleStoryRecordRepository } from './nodeFsConsoleStoryRecordRepository';

const stories: ConsoleStory[] = [
  {
    storyOptionId: 'story-2',
    name: 'Second',
    color: 'BLUE',
    description: 'Second',
    order: 1,
  },
  {
    storyOptionId: 'story-1',
    name: 'First',
    color: 'RED',
    description: 'First',
    order: 0,
  },
];

const createFileSystem = (
  readTextIfExists: ConsoleV2DurableFileSystem['readTextIfExists'],
) => {
  let storedText: string | undefined;
  const fileSystem: ConsoleV2DurableFileSystem = {
    ensureDirectory: async () => undefined,
    readTextIfExists,
    writeText: async (_filePath, text) => {
      storedText = text;
    },
    syncFile: async () => undefined,
    renameFile: async () => undefined,
    syncDirectory: async () => undefined,
  };
  return { fileSystem, getStoredText: () => storedText };
};

describe('createNodeFsConsoleStoryRecordRepository', () => {
  it('loads missing records as undefined and round-trips saved stories including order', async () => {
    const savingFileSystem = createFileSystem(async () => undefined);
    const repository = createNodeFsConsoleStoryRecordRepository({
      baseDirectory: '/base',
      fileSystem: savingFileSystem.fileSystem,
    });

    await expect(repository.load('UMINO-1')).resolves.toBeUndefined();
    await repository.save('UMINO-1', stories);
    const storedText = savingFileSystem.getStoredText();
    await expect(
      createNodeFsConsoleStoryRecordRepository({
        baseDirectory: '/base',
        fileSystem: createFileSystem(async () => storedText).fileSystem,
      }).load('UMINO-1'),
    ).resolves.toEqual(stories);
  });

  it('guards the project code before reading', async () => {
    const fileSystem = createFileSystem(async () => undefined);
    await expect(
      createNodeFsConsoleStoryRecordRepository({
        baseDirectory: '/base',
        fileSystem: fileSystem.fileSystem,
      }).load('a/b'),
    ).rejects.toBeInstanceOf(ConsoleV2InvalidProjectCodeError);
  });
});
