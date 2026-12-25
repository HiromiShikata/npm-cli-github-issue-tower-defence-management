import type { ConsoleOperationLedger } from '../../domain/consoleOperation';
import type { ConsoleV2DurableFileSystem } from './consoleV2DurableFileSystem';
import { ConsoleV2InvalidProjectCodeError } from './consoleV2ProjectStorePath';
import { ConsoleV2StoredRecordError } from './consoleV2StoredRecord';
import { createNodeFsConsoleOperationLedgerRepository } from './nodeFsConsoleOperationLedgerRepository';

const ledger: ConsoleOperationLedger = {
  entries: [
    {
      operation: {
        operationId: 'operation-1',
        kind: 'Status',
        value: { kind: 'Status', statusName: 'Preparation', commentBody: null },
        projectItemId: 'item-1',
      },
      outcome: { kind: 'rejected', reason: 'projectItemClosedElsewhere' },
    },
  ],
};

const projectLedger: ConsoleOperationLedger = {
  entries: [
    {
      operation: {
        operationId: 'operation-project',
        kind: 'DeleteStory',
        value: { kind: 'DeleteStory', storyOptionId: 'story-1' },
        projectItemId: null,
      },
      outcome: { kind: 'applied' },
    },
  ],
};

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

describe('createNodeFsConsoleOperationLedgerRepository', () => {
  it('loads an empty ledger when the file is missing and round-trips a saved ledger', async () => {
    let storedText: string | undefined;
    const fileSystem = createFileSystem(async () => storedText);
    fileSystem.fileSystem.writeText = async (_filePath, text) => {
      storedText = text;
    };
    const repository = createNodeFsConsoleOperationLedgerRepository({
      baseDirectory: '/base',
      fileSystem: fileSystem.fileSystem,
    });

    await expect(repository.load('UMINO-1')).resolves.toEqual({ entries: [] });
    await repository.save('UMINO-1', ledger);
    expect(
      await createNodeFsConsoleOperationLedgerRepository({
        baseDirectory: '/base',
        fileSystem: createFileSystem(async () => storedText).fileSystem,
      }).load('UMINO-1'),
    ).toEqual(ledger);
  });

  it('round-trips a saved project-level operation with a null project item ID', async () => {
    let storedText: string | undefined;
    const fileSystem = createFileSystem(async () => storedText);
    fileSystem.fileSystem.writeText = async (_filePath, text) => {
      storedText = text;
    };
    const repository = createNodeFsConsoleOperationLedgerRepository({
      baseDirectory: '/base',
      fileSystem: fileSystem.fileSystem,
    });

    await repository.save('UMINO-1', projectLedger);

    await expect(
      createNodeFsConsoleOperationLedgerRepository({
        baseDirectory: '/base',
        fileSystem: createFileSystem(async () => storedText).fileSystem,
      }).load('UMINO-1'),
    ).resolves.toEqual(projectLedger);
  });

  it('rejects invalid JSON, unknown operation kinds, and unknown rejection reasons', async () => {
    const cases = [
      '{',
      JSON.stringify({
        entries: [
          {
            operation: {
              operationId: 'id',
              kind: 'Unknown',
              projectItemId: 'item',
            },
            outcome: { kind: 'applied' },
          },
        ],
      }),
      JSON.stringify({
        entries: [
          {
            operation: ledger.entries[0].operation,
            outcome: { kind: 'rejected', reason: 'Unknown' },
          },
        ],
      }),
    ];

    for (const text of cases) {
      const repository = createNodeFsConsoleOperationLedgerRepository({
        baseDirectory: '/base',
        fileSystem: createFileSystem(async () => text).fileSystem,
      });
      await expect(repository.load('UMINO-1')).rejects.toBeInstanceOf(
        ConsoleV2StoredRecordError,
      );
    }
  });

  it.each([
    {
      operation: {
        operationId: 'id',
        kind: 'Status',
        projectItemId: 'item',
      },
      outcome: { kind: 'applied' },
    },
    {
      operation: {
        operationId: 'id',
        kind: 'Status',
        value: { kind: 'Story', storyOptionId: 'story-a' },
        projectItemId: 'item',
      },
      outcome: { kind: 'applied' },
    },
  ])('rejects an operation with an invalid value: %#', async (entry) => {
    const repository = createNodeFsConsoleOperationLedgerRepository({
      baseDirectory: '/base',
      fileSystem: createFileSystem(async () =>
        JSON.stringify({ entries: [entry] }),
      ).fileSystem,
    });
    await expect(repository.load('UMINO-1')).rejects.toBeInstanceOf(
      ConsoleV2StoredRecordError,
    );
  });

  it('treats ENOENT as an empty ledger and guards the project code before reading', async () => {
    const enoent = Object.assign(new Error('missing'), { code: 'ENOENT' });
    const missing = createFileSystem(async () => {
      throw enoent;
    });
    const repository = createNodeFsConsoleOperationLedgerRepository({
      baseDirectory: '/base',
      fileSystem: missing.fileSystem,
    });

    await expect(repository.load('UMINO-1')).resolves.toEqual({ entries: [] });
    expect(missing.calls).toEqual([]);

    const invalid = createFileSystem(async () => undefined);
    await expect(
      createNodeFsConsoleOperationLedgerRepository({
        baseDirectory: '/base',
        fileSystem: invalid.fileSystem,
      }).load('../x'),
    ).rejects.toBeInstanceOf(ConsoleV2InvalidProjectCodeError);
    expect(invalid.calls).toEqual([]);
  });
});
