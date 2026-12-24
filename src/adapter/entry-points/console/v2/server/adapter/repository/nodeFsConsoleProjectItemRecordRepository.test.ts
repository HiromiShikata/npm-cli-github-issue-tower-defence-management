import type { ConsoleProjectItem } from '../../domain/consoleProjectItem';
import type { ConsoleV2DurableFileSystem } from './consoleV2DurableFileSystem';
import { ConsoleV2InvalidProjectCodeError } from './consoleV2ProjectStorePath';
import { ConsoleV2StoredRecordError } from './consoleV2StoredRecord';
import { createNodeFsConsoleProjectItemRecordRepository } from './nodeFsConsoleProjectItemRecordRepository';

const projectItems: ConsoleProjectItem[] = [
  {
    projectItemId: 'item-1',
    kind: 'PullRequest',
    number: 2,
    title: 'Pull request',
    status: '',
    storyOptionId: 'story-1',
    agent: 'agent-1',
    nextActionDate: '2026-12-24',
    nextActionHour: 23,
    updatedAt: '2026-12-24T00:00:00.000Z',
        isClosed: false,
        assigneeLogins: [],
        dependedIssueUrls: [],
        statusLabelTargetStatus: null,
        hasStatusLabelMismatch: false,
  },
];

const createFileSystem = (
  readTextIfExists: ConsoleV2DurableFileSystem['readTextIfExists'],
) => {
  const calls: string[] = [];
  return {
    calls,
    fileSystem: {
      ensureDirectory: async (directoryPath: string) => {
        calls.push(`ensure:${directoryPath}`);
      },
      readTextIfExists,
      writeText: async (filePath: string, text: string) => {
        calls.push(`write:${filePath}:${text}`);
      },
      syncFile: async (filePath: string) => {
        calls.push(`sync-file:${filePath}`);
      },
      renameFile: async (fromPath: string, toPath: string) => {
        calls.push(`rename:${fromPath}:${toPath}`);
      },
      syncDirectory: async (directoryPath: string) => {
        calls.push(`sync-directory:${directoryPath}`);
      },
    } satisfies ConsoleV2DurableFileSystem,
  };
};

describe('createNodeFsConsoleProjectItemRecordRepository', () => {
  it('loads missing records as undefined and round-trips saved records', async () => {
    let storedText: string | undefined;
    const savingFileSystem = createFileSystem(async () => storedText);
    savingFileSystem.fileSystem.writeText = async (_filePath, text) => {
      storedText = text;
    };
    const repository = createNodeFsConsoleProjectItemRecordRepository({
      baseDirectory: '/base',
      fileSystem: savingFileSystem.fileSystem,
    });

    await expect(repository.load('UMINO-1')).resolves.toBeUndefined();
    await repository.save('UMINO-1', projectItems);
    await expect(
      createNodeFsConsoleProjectItemRecordRepository({
        baseDirectory: '/base',
        fileSystem: createFileSystem(async () => storedText).fileSystem,
      }).load('UMINO-1'),
    ).resolves.toEqual(projectItems);
  });

  it('rejects invalid JSON, invalid item kinds, and non-integer numbers', async () => {
    const cases = [
      '{',
      JSON.stringify([{ ...projectItems[0], kind: 'Other' }]),
      JSON.stringify([{ ...projectItems[0], number: 1.5 }]),
    ];

    for (const text of cases) {
      const repository = createNodeFsConsoleProjectItemRecordRepository({
        baseDirectory: '/base',
        fileSystem: createFileSystem(async () => text).fileSystem,
      });
      await expect(repository.load('UMINO-1')).rejects.toBeInstanceOf(
        ConsoleV2StoredRecordError,
      );
    }
  });

  it('treats ENOENT as missing and guards the project code before reading', async () => {
    const enoent = Object.assign(new Error('missing'), { code: 'ENOENT' });
    const missing = createFileSystem(async () => {
      throw enoent;
    });
    await expect(
      createNodeFsConsoleProjectItemRecordRepository({
        baseDirectory: '/base',
        fileSystem: missing.fileSystem,
      }).load('UMINO-1'),
    ).resolves.toBeUndefined();
    expect(missing.calls).toEqual([]);

    const invalid = createFileSystem(async () => undefined);
    await expect(
      createNodeFsConsoleProjectItemRecordRepository({
        baseDirectory: '/base',
        fileSystem: invalid.fileSystem,
      }).load('a/b'),
    ).rejects.toBeInstanceOf(ConsoleV2InvalidProjectCodeError);
    expect(invalid.calls).toEqual([]);
  });
});
