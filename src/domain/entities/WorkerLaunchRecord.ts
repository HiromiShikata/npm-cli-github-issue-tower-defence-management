export const WORKER_LAUNCH_SETTLEMENTS = [
  'fleetInterrupted',
  'notStarted',
  'finished',
  'failedCounted',
] as const;

export type WorkerLaunchSettlement = (typeof WORKER_LAUNCH_SETTLEMENTS)[number];

/**
 * A launch made by TDPM. TDPM does not know which host `aw` selected when it
 * creates the record, so the launch host is initially null and is filled from
 * the launch host's `aw` state later.
 */
export type WorkerLaunchRecord = {
  launchId: string;
  issueUrl: string;
  hostName: string | null;
  hostBootId: string | null;
  launchedAt: string;
  oauthTokenName: string | null;
  settlement: WorkerLaunchSettlement | null;
};
