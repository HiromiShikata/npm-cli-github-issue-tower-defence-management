import type { ConsoleOperationLedger } from '../../domain/consoleOperation';

export type ConsoleOperationLedgerRepository = {
  load: (projectCode: string) => Promise<ConsoleOperationLedger>;
  save: (projectCode: string, ledger: ConsoleOperationLedger) => Promise<void>;
};
