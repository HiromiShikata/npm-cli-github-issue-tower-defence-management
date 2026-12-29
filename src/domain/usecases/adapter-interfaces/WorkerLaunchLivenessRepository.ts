export type WorkerHost = {
  name: string;
  address: string;
  port: number;
  user: string;
  tdpmBin?: string;
};

/** One `aw` launch record as written on the launch host, plus what the host reports now. */
export type WorkerHostAwLaunch = {
  launchId: string;
  issueUrl: string;
  bootId: string;
  pid: number | null;
  pidStartTime: string | null;
  liveProcessStartTime: string | null;
  endedAt: string | null;
  endReason: string | null;
  exitCode: number | null;
  logLastModifiedEpochSeconds: number | null;
};

export type WorkerHostLivenessReading =
  | {
      kind: 'reachable';
      bootId: string;
      nowEpochSeconds: number;
      launches: WorkerHostAwLaunch[];
      runningIssueUrls: string[];
    }
  | { kind: 'unknown'; reason: string };

/** Reads a host's state with one connection. A connection failure or timeout is `unknown`. */
export interface WorkerLaunchLivenessRepository {
  readLaunchLiveness(host: WorkerHost): Promise<WorkerHostLivenessReading>;
}
