import * as fs from 'fs';
import * as path from 'path';
import type { WorkerLaunchHostPauseStore } from '../../domain/usecases/adapter-interfaces/WorkerLaunchHostPauseStore';

const PAUSE_FILE_SUFFIX = '.pause';

export class FileSystemWorkerLaunchHostPauseStore implements WorkerLaunchHostPauseStore {
  constructor(private readonly directoryPath: string) {}

  pausedHostNames = (nowEpochMilliseconds: number): string[] => {
    if (!fs.existsSync(this.directoryPath)) return [];
    return fs
      .readdirSync(this.directoryPath)
      .filter((entry) => entry.endsWith(PAUSE_FILE_SUFFIX))
      .filter((entry) => {
        const untilEpochMilliseconds = Number(
          fs.readFileSync(path.join(this.directoryPath, entry), 'utf8'),
        );
        return (
          Number.isFinite(untilEpochMilliseconds) &&
          untilEpochMilliseconds > nowEpochMilliseconds
        );
      })
      .map((entry) =>
        decodeURIComponent(entry.slice(0, -PAUSE_FILE_SUFFIX.length)),
      );
  };

  pause = (hostName: string, untilEpochMilliseconds: number): void => {
    fs.mkdirSync(this.directoryPath, { recursive: true });
    const target = path.join(
      this.directoryPath,
      `${encodeURIComponent(hostName)}${PAUSE_FILE_SUFFIX}`,
    );
    const temporary = `${target}.${process.pid}.tmp`;
    fs.writeFileSync(temporary, String(untilEpochMilliseconds));
    fs.renameSync(temporary, target);
  };
}
