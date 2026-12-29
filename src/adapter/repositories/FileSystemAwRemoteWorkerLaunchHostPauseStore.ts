import { readFileSync, readdirSync, existsSync } from 'fs';
import path from 'path';

export class FileSystemAwRemoteWorkerLaunchHostPauseStore {
  constructor(private readonly directoryPath: string) {}

  pausedHostNames = (nowEpochSeconds: number): string[] => {
    if (!existsSync(this.directoryPath)) return [];
    return readdirSync(this.directoryPath)
      .filter((entry) => entry.endsWith('.paused'))
      .filter((entry) => {
        const pausedAt = Number(
          readFileSync(path.join(this.directoryPath, entry), 'utf8').trim(),
        );
        return (
          Number.isFinite(pausedAt) &&
          nowEpochSeconds - pausedAt < this.pauseSeconds
        );
      })
      .map((entry) => entry.slice(0, -'.paused'.length));
  };

  private readonly pauseSeconds = Number(
    process.env.AW_REMOTE_PAUSE_SECONDS ?? '60',
  );
}
