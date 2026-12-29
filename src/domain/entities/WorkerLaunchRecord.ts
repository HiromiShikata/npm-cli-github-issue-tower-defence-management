export const WORKER_LAUNCH_SETTLEMENTS = [
  'fleetInterrupted',
  'notStarted',
  'finished',
  'failedCounted',
] as const;

export type WorkerLaunchSettlement = (typeof WORKER_LAUNCH_SETTLEMENTS)[number];

/**
 * A launch made by TDPM on the machine TDPM runs on. The worker's own state
 * (boot ID, pid, end reason) is recorded on the launch host by `aw`; this
 * record only ties a launch identifier to an issue and to the host it went to.
 */
export type WorkerLaunchRecord = {
  launchId: string;
  issueUrl: string;
  hostName: string;
  hostBootId: string | null;
  launchedAt: string;
  oauthTokenName: string | null;
  settlement: WorkerLaunchSettlement | null;
};
