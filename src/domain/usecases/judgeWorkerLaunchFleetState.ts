import { WorkerLaunchRecord } from '../entities/WorkerLaunchRecord';
import {
  WorkerHostAwLaunch,
  WorkerHostLivenessReading,
} from './adapter-interfaces/WorkerLaunchLivenessRepository';

/**
 * How long a launch may stay without any `aw` record on its host before it
 * is treated as never started.
 */
export const LAUNCH_RECORD_GRACE_SECONDS = 30 * 60;

export type FleetLaunchJudgement =
  // alive, unknown, or already settled: the caller changes nothing
  | { kind: 'noAction' }
  // the worker was stopped by the fleet, not by the task: back to Awaiting Workspace, not counted
  | { kind: 'fleetInterrupted'; launchId: string }
  // the launch never started a worker: back to Awaiting Workspace, not counted
  | { kind: 'notStarted'; launchId: string }
  // the worker ended by itself or stalled: counted once as a task failure
  | { kind: 'workerFailed'; launchId: string }
  // no launch record anywhere and every host answered: the legacy orphan path applies
  | { kind: 'legacyOrphan' };

export const judgeWorkerLaunchFleetState = (params: {
  issueUrl: string;
  latestRecord: WorkerLaunchRecord | null;
  configuredHostNames: string[];
  hostStates: ReadonlyMap<string, WorkerHostLivenessReading>;
  staleLogThresholdSeconds: number | null;
  nowEpochSeconds: number;
}): FleetLaunchJudgement => {
  if (params.configuredHostNames.length === 0) {
    return { kind: 'noAction' };
  }
  if (params.latestRecord === null) {
    return judgeWithoutRecord(params);
  }
  const record = params.latestRecord;
  if (record.settlement !== null) {
    return { kind: 'noAction' };
  }
  if (!params.configuredHostNames.includes(record.hostName)) {
    return { kind: 'fleetInterrupted', launchId: record.launchId };
  }
  const state = params.hostStates.get(record.hostName);
  if (state === undefined || state.kind === 'unknown') {
    return { kind: 'noAction' };
  }
  const awLaunch = state.launches.find(
    (launch) => launch.launchId === record.launchId,
  );
  if (awLaunch === undefined) {
    if (state.runningIssueUrls.includes(params.issueUrl)) {
      return { kind: 'noAction' };
    }
    const launchedAtEpochSeconds = Date.parse(record.launchedAt) / 1000;
    if (
      params.nowEpochSeconds - launchedAtEpochSeconds >=
      LAUNCH_RECORD_GRACE_SECONDS
    ) {
      return { kind: 'notStarted', launchId: record.launchId };
    }
    return { kind: 'noAction' };
  }
  if (awLaunch.bootId !== state.bootId) {
    return { kind: 'fleetInterrupted', launchId: record.launchId };
  }
  if (awLaunch.endedAt === null) {
    if (!isProcessAlive(awLaunch)) {
      return { kind: 'workerFailed', launchId: record.launchId };
    }
    if (
      isLogStale(
        awLaunch,
        params.nowEpochSeconds,
        params.staleLogThresholdSeconds,
      )
    ) {
      return { kind: 'workerFailed', launchId: record.launchId };
    }
    return { kind: 'noAction' };
  }
  return judgeEndedLaunch(awLaunch);
};

const judgeEndedLaunch = (
  awLaunch: WorkerHostAwLaunch,
): FleetLaunchJudgement => {
  switch (awLaunch.endReason) {
    case 'stoppedBySignal':
    case 'apiProxyUnreachable':
      return { kind: 'fleetInterrupted', launchId: awLaunch.launchId };
    case 'launchRefused':
      return { kind: 'notStarted', launchId: awLaunch.launchId };
    default:
      return { kind: 'workerFailed', launchId: awLaunch.launchId };
  }
};

const isProcessAlive = (awLaunch: WorkerHostAwLaunch): boolean =>
  awLaunch.pid !== null &&
  awLaunch.pidStartTime !== null &&
  awLaunch.liveProcessStartTime === awLaunch.pidStartTime;

const isLogStale = (
  awLaunch: WorkerHostAwLaunch,
  nowEpochSeconds: number,
  staleLogThresholdSeconds: number | null,
): boolean =>
  staleLogThresholdSeconds !== null &&
  awLaunch.logLastModifiedEpochSeconds !== null &&
  nowEpochSeconds - awLaunch.logLastModifiedEpochSeconds >
    staleLogThresholdSeconds;

const judgeWithoutRecord = (params: {
  issueUrl: string;
  configuredHostNames: string[];
  hostStates: ReadonlyMap<string, WorkerHostLivenessReading>;
}): FleetLaunchJudgement => {
  let everyHostAnswered = true;
  for (const hostName of params.configuredHostNames) {
    const state = params.hostStates.get(hostName);
    if (state === undefined || state.kind === 'unknown') {
      everyHostAnswered = false;
      continue;
    }
    if (state.runningIssueUrls.includes(params.issueUrl)) {
      return { kind: 'noAction' };
    }
  }
  if (!everyHostAnswered) {
    return { kind: 'noAction' };
  }
  return { kind: 'legacyOrphan' };
};
