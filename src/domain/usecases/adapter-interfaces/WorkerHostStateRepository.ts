import type { WorkerHostStateReading } from '../workerLaunchHostSelection';

export type RemoteWorkerLaunchHostTarget = {
  kind: 'remote';
  name: string;
  address: string;
  port: number;
  user: string;
  tdpmBin?: string;
};

export type LocalWorkerLaunchHostTarget = {
  kind: 'local';
  name: 'local';
  liveSessionCountCommand: string | null;
  runQueueStateFilePath: string | null;
  tdpmBin?: string;
};

export type WorkerLaunchHostTarget =
  RemoteWorkerLaunchHostTarget | LocalWorkerLaunchHostTarget;

export interface WorkerHostStateRepository {
  readWorkerHostState(
    target: WorkerLaunchHostTarget,
  ): Promise<WorkerHostStateReading>;
}
