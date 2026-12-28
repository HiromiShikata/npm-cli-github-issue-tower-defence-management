export interface WorkerLaunchHostPauseStore {
  pausedHostNames(nowEpochMilliseconds: number): string[];
  pause(hostName: string, untilEpochMilliseconds: number): void;
}
