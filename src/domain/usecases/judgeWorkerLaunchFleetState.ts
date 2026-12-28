import { WorkerLaunchRecord } from '../entities/WorkerLaunchRecord';
import {
  WorkerHostAwLaunch,
  WorkerHostLivenessReading,
} from './adapter-interfaces/WorkerLaunchLivenessRepository';

export const LAUNCH_RECORD_GRACE_SECONDS = 30 * 60;

export type FleetLaunchJudgement =
  // alive, unknown, or already settled: the caller changes nothing
  | {
      kind: 'noAction';
      launchId?: string;
      launchHostName?: string;
      launchHostBootId?: string;
    }
  // the worker was stopped by the fleet, not by the task: back to Awaiting Workspace, not counted
  | {
      kind: 'fleetInterrupted';
      launchId: string;
      launchHostName?: string;
      launchHostBootId?: string;
    }
  // the launch never started a worker: back to Awaiting Workspace, not counted
  | {
      kind: 'notStarted';
      launchId: string;
      launchHostName: string;
      launchHostBootId: string;
    }
  // the worker ended by itself or stalled: counted once as a task failure
  | {
      kind: 'workerFailed';
      launchId: string;
      launchHostName: string;
      launchHostBootId: string;
    }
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
  if (
    record.hostName !== null &&
    !params.configuredHostNames.includes(record.hostName)
  ) {
    return { kind: 'fleetInterrupted', launchId: record.launchId };
  }
  let launchHostName: string | null = null;
  let state:
    Extract<WorkerHostLivenessReading, { kind: 'reachable' }> | undefined;
  let awLaunch: WorkerHostAwLaunch | undefined;
  for (const hostName of params.configuredHostNames) {
    const candidateState = params.hostStates.get(hostName);
    if (candidateState?.kind !== 'reachable') {
      continue;
    }
    const candidateLaunch = candidateState.launches.find(
      (launch) => launch.launchId === record.launchId,
    );
    if (candidateLaunch !== undefined) {
      launchHostName = hostName;
      state = candidateState;
      awLaunch = candidateLaunch;
      break;
    }
  }
  if (
    launchHostName === null ||
    state === undefined ||
    awLaunch === undefined
  ) {
    if (
      params.configuredHostNames.every((hostName) => {
        const hostState = params.hostStates.get(hostName);
        return hostState !== undefined && hostState.kind === 'reachable';
      })
    ) {
      if (
        params.configuredHostNames.some((hostName) => {
          const hostState = params.hostStates.get(hostName);
          return (
            hostState?.kind === 'reachable' &&
            hostState.runningIssueUrls.includes(params.issueUrl)
          );
        })
      ) {
        return { kind: 'noAction' };
      }
      const launchAgeSeconds =
        params.nowEpochSeconds - Date.parse(record.launchedAt) / 1000;
      if (launchAgeSeconds < LAUNCH_RECORD_GRACE_SECONDS) {
        return { kind: 'noAction' };
      }
      return { kind: 'legacyOrphan' };
    }
    return { kind: 'noAction' };
  }
  if (awLaunch.bootId !== state.bootId) {
    return {
      kind: 'fleetInterrupted',
      launchId: record.launchId,
      launchHostName,
      launchHostBootId: awLaunch.bootId,
    };
  }
  if (awLaunch.endedAt === null) {
    if (!isProcessAlive(awLaunch)) {
      return {
        kind: 'workerFailed',
        launchId: record.launchId,
        launchHostName,
        launchHostBootId: awLaunch.bootId,
      };
    }
    if (
      isLogStale(
        awLaunch,
        params.nowEpochSeconds,
        params.staleLogThresholdSeconds,
      )
    ) {
      return {
        kind: 'workerFailed',
        launchId: record.launchId,
        launchHostName,
        launchHostBootId: awLaunch.bootId,
      };
    }
    return {
      kind: 'noAction',
      launchId: record.launchId,
      launchHostName,
      launchHostBootId: awLaunch.bootId,
    };
  }
  return judgeEndedLaunch(awLaunch, launchHostName);
};

const judgeEndedLaunch = (
  awLaunch: WorkerHostAwLaunch,
  launchHostName: string,
): FleetLaunchJudgement => {
  switch (awLaunch.endReason) {
    case 'stoppedBySignal':
    case 'apiProxyUnreachable':
      return {
        kind: 'fleetInterrupted',
        launchId: awLaunch.launchId,
        launchHostName,
        launchHostBootId: awLaunch.bootId,
      };
    case 'launchRefused':
      return {
        kind: 'notStarted',
        launchId: awLaunch.launchId,
        launchHostName,
        launchHostBootId: awLaunch.bootId,
      };
    default:
      return {
        kind: 'workerFailed',
        launchId: awLaunch.launchId,
        launchHostName,
        launchHostBootId: awLaunch.bootId,
      };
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
    if (state?.kind !== 'reachable') {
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
