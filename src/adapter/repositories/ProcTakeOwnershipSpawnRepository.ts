import * as fs from 'fs';
import * as path from 'path';
import { claudePrintModeFlagOf } from '../../domain/entities/ClaudePrintModeFlag';
import type {
  TakeOwnershipSpawn,
  TakeOwnershipSpawnRepository,
} from '../../domain/usecases/adapter-interfaces/TakeOwnershipSpawnRepository';
import { ProcTakeOwnershipWorkerSessionReader } from './ProcTakeOwnershipWorkerSessionReader';

const DEFAULT_PROC_DIRECTORY = '/proc';
const LOG_PATH_PATTERN = /\/logs-aw\/[^\0"]+\.log/;
const TAKE_OWNERSHIP_ISSUE_URL_PATTERN =
  /Take ownership of (https:\/\/github\.com\/[^\s\0"]+)/;
const ISSUE_URL_PATTERN = /https:\/\/github\.com\/[^\s\0"]+/;
const isProcessEndedError = (error: unknown): boolean =>
  typeof error === 'object' &&
  error !== null &&
  'code' in error &&
  (error.code === 'ENOENT' || error.code === 'ESRCH');

const extractLogPath = (cmdline: string): string | null => {
  const match = cmdline.match(LOG_PATH_PATTERN);
  return match === null ? null : match[0];
};

export class ProcTakeOwnershipSpawnRepository implements TakeOwnershipSpawnRepository {
  private readonly workerSessionReader: ProcTakeOwnershipWorkerSessionReader;

  constructor(private readonly procDirectory: string = DEFAULT_PROC_DIRECTORY) {
    this.workerSessionReader = new ProcTakeOwnershipWorkerSessionReader(
      procDirectory,
    );
  }

  listSpawns = (): TakeOwnershipSpawn[] =>
    this.workerSessionReader.listWorkerSessions().flatMap((session) =>
      session.workerProcesses.flatMap((workerProcess) => {
        const logPath = extractLogPath(workerProcess.rawCommandLine);
        const issueUrlMatch = workerProcess.rawCommandLine.match(
          TAKE_OWNERSHIP_ISSUE_URL_PATTERN,
        );
        return logPath === null
          ? []
          : [
              {
                token: session.sessionToken,
                logPath,
                issueUrl: issueUrlMatch?.[1] ?? null,
              },
            ];
      }),
    );

  listRunningIssueUrls = (): string[] => {
    const urls: string[] = [];
    for (const pidDirectory of this.listProcessIdDirectories()) {
      const rawCmdline = this.readRawCmdline(pidDirectory);
      if (rawCmdline === null) {
        continue;
      }
      const commandArguments = rawCmdline
        .split('\0')
        .filter((argument) => argument.length > 0);
      if (!claudePrintModeFlagOf(commandArguments)) {
        continue;
      }
      const match =
        rawCmdline.match(TAKE_OWNERSHIP_ISSUE_URL_PATTERN) ??
        rawCmdline.match(ISSUE_URL_PATTERN);
      if (match !== null) {
        urls.push(match[1] ?? match[0]);
      }
    }
    return urls;
  };

  private listProcessIdDirectories = (): string[] => {
    return fs
      .readdirSync(this.procDirectory)
      .filter((entry) => /^\d+$/.test(entry));
  };

  private readRawCmdline = (processIdDirectory: string): string | null => {
    const cmdlinePath = path.join(
      this.procDirectory,
      processIdDirectory,
      'cmdline',
    );
    try {
      return fs.readFileSync(cmdlinePath, 'utf8');
    } catch (error) {
      if (isProcessEndedError(error)) return null;
      throw error;
    }
  };
}
