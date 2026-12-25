import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { ConsoleOperationLedger } from '../../domain/consoleOperation';
import { createNodeFsConsoleDurableFileSystem } from './nodeFsConsoleDurableFileSystem';
import { createNodeFsConsoleOperationLedgerRepository } from './nodeFsConsoleOperationLedgerRepository';
import { ConsoleV2InvalidProjectCodeError } from './consoleV2ProjectStorePath';

describe('nodeFsConsoleOperationLedgerRepository integration', () => {
  let temporaryDirectory: string;

  beforeEach(async () => {
    temporaryDirectory = await mkdtemp(
      path.join(os.tmpdir(), 'console-v2-operation-ledger-'),
    );
  });

  afterEach(async () => {
    await rm(temporaryDirectory, { recursive: true, force: true });
  });

  it('round-trips through the real file system after a restart', async () => {
    const ledger: ConsoleOperationLedger = {
      entries: [
        {
          operation: {
            operationId: 'operation-1',
            kind: 'Status',
            value: {
              kind: 'Status',
              statusName: 'Preparation',
              commentBody: null,
            },
            projectItemId: 'item-1',
          },
          outcome: { kind: 'applied' },
        },
      ],
    };
    const firstRepository = createNodeFsConsoleOperationLedgerRepository({
      baseDirectory: temporaryDirectory,
      fileSystem: createNodeFsConsoleDurableFileSystem(),
    });

    await firstRepository.save('UMINO-1', ledger);

    const secondRepository = createNodeFsConsoleOperationLedgerRepository({
      baseDirectory: temporaryDirectory,
      fileSystem: createNodeFsConsoleDurableFileSystem(),
    });
    await expect(secondRepository.load('UMINO-1')).resolves.toEqual(ledger);
  });

  it('rejects invalid project codes', async () => {
    const repository = createNodeFsConsoleOperationLedgerRepository({
      baseDirectory: temporaryDirectory,
      fileSystem: createNodeFsConsoleDurableFileSystem(),
    });

    await expect(repository.load('../x')).rejects.toBeInstanceOf(
      ConsoleV2InvalidProjectCodeError,
    );
  });
});
