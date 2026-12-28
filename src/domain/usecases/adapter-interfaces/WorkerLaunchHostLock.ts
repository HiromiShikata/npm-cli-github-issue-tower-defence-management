export interface WorkerLaunchHostLock {
  acquire(hostName: string): Promise<() => void>;
}
