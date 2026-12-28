import type { ConsoleProject } from '../../domain/consoleProject';
import type { ConsoleV2DurableFileSystem } from './consoleV2DurableFileSystem';
import { ConsoleV2InvalidProjectCodeError } from './consoleV2ProjectStorePath';
import { ConsoleV2StoredRecordError } from './consoleV2StoredRecord';
import { createNodeFsConsoleProjectRecordRepository } from './nodeFsConsoleProjectRecordRepository';

const project: ConsoleProject = {
  pjcode: 'UMINO',
  name: 'Project',
  githubProjectUrl: 'https://github.com/users/owner/projects/1',
};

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

describe('createNodeFsConsoleProjectRecordRepository', () => {
  it('loads a missing record as undefined and round-trips the saved project', async () => {
    const savingFileSystem = createFileSystem(async () => undefined);
    const repository = createNodeFsConsoleProjectRecordRepository({
      baseDirectory: '/base',
      fileSystem: savingFileSystem.fileSystem,
    });

    await expect(repository.load('UMINO')).resolves.toBeUndefined();
    await repository.save('UMINO', project);
    const storedText = savingFileSystem.getStoredText();
    await expect(
      createNodeFsConsoleProjectRecordRepository({
        baseDirectory: '/base',
        fileSystem: createFileSystem(async () => storedText).fileSystem,
      }).load('UMINO'),
    ).resolves.toEqual(project);
  });

  it('treats a read that reports ENOENT as a missing record', async () => {
    const repository = createNodeFsConsoleProjectRecordRepository({
      baseDirectory: '/base',
      fileSystem: createFileSystem(async () => {
        throw Object.assign(new Error('missing'), { code: 'ENOENT' });
      }).fileSystem,
    });

    await expect(repository.load('UMINO')).resolves.toBeUndefined();
  });

  it('rethrows any other read failure instead of treating the record as missing', async () => {
    const error = Object.assign(new Error('denied'), { code: 'EACCES' });
    const repository = createNodeFsConsoleProjectRecordRepository({
      baseDirectory: '/base',
      fileSystem: createFileSystem(async () => {
        throw error;
      }).fileSystem,
    });

    await expect(repository.load('UMINO')).rejects.toBe(error);
  });

  it.each([
    { name: 'malformed JSON', text: '{"pjcode":' },
    { name: 'a JSON value that is not a project', text: '{"pjcode":1}' },
    { name: 'a JSON array', text: '[]' },
  ])(
    'rejects a record holding $name instead of returning a project',
    async ({ text }) => {
      const repository = createNodeFsConsoleProjectRecordRepository({
        baseDirectory: '/base',
        fileSystem: createFileSystem(async () => text).fileSystem,
      });

      await expect(repository.load('UMINO')).rejects.toBeInstanceOf(
        ConsoleV2StoredRecordError,
      );
    },
  );

  it('guards the project code before reading', async () => {
    const fileSystem = createFileSystem(async () => undefined);
    await expect(
      createNodeFsConsoleProjectRecordRepository({
        baseDirectory: '/base',
        fileSystem: fileSystem.fileSystem,
      }).load('a/b'),
    ).rejects.toBeInstanceOf(ConsoleV2InvalidProjectCodeError);
  });
});
