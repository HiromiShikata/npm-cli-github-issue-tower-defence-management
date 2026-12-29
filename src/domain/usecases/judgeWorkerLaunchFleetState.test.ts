import {
  judgeWorkerLaunchFleetState,
  FleetLaunchJudgement,
} from './judgeWorkerLaunchFleetState';
import { WorkerLaunchRecord } from '../entities/WorkerLaunchRecord';
import {
  WorkerHostAwLaunch,
  WorkerHostLivenessReading,
} from './adapter-interfaces/WorkerLaunchLivenessRepository';

const ISSUE_URL = 'https://github.com/user/repo/issues/10';
const NOW = Date.parse('2027-01-15T08:00:00Z') / 1000;
const LAUNCHED_AT = new Date((NOW - 600) * 1000).toISOString();
const HOST = 'worker-a';
const OTHER_HOST = 'worker-b';
const BOOT = 'boot-current';
const LAUNCH_ID = 'launch-0001';
const STALE_THRESHOLD_SECONDS = 30 * 60;

const record = (
  overrides: Partial<WorkerLaunchRecord> & { hostName?: string | null } = {},
): WorkerLaunchRecord => {
  const base: WorkerLaunchRecord = {
    launchId: LAUNCH_ID,
    issueUrl: ISSUE_URL,
    hostName: HOST,
    hostBootId: null,
    launchedAt: LAUNCHED_AT,
    oauthTokenName: 'token-a',
    settlement: null,
  };
  return { ...base, ...overrides };
};

const awLaunch = (
  overrides: Partial<WorkerHostAwLaunch> = {},
): WorkerHostAwLaunch => ({
  launchId: LAUNCH_ID,
  issueUrl: ISSUE_URL,
  bootId: BOOT,
  pid: 4321,
  pidStartTime: '900001',
  liveProcessStartTime: '900001',
  endedAt: null,
  endReason: null,
  exitCode: null,
  logLastModifiedEpochSeconds: NOW - 60,
  ...overrides,
});

const reachable = (
  overrides: Partial<
    Extract<WorkerHostLivenessReading, { kind: 'reachable' }>
  > = {},
): WorkerHostLivenessReading => ({
  kind: 'reachable',
  bootId: BOOT,
  nowEpochSeconds: NOW,
  launches: [],
  runningIssueUrls: [],
  ...overrides,
});

const unknown: WorkerHostLivenessReading = {
  kind: 'unknown',
  reason: 'ssh exited with 255',
};

const judge = (params: {
  latestRecord?: WorkerLaunchRecord | null;
  hostStates?: Record<string, WorkerHostLivenessReading>;
  configuredHostNames?: string[];
  staleLogThresholdSeconds?: number | null;
  nowEpochSeconds?: number;
}): FleetLaunchJudgement =>
  judgeWorkerLaunchFleetState({
    issueUrl: ISSUE_URL,
    latestRecord: params.latestRecord ?? null,
    configuredHostNames: params.configuredHostNames ?? [HOST, OTHER_HOST],
    hostStates: new Map(Object.entries(params.hostStates ?? {})),
    staleLogThresholdSeconds:
      params.staleLogThresholdSeconds === undefined
        ? STALE_THRESHOLD_SECONDS
        : params.staleLogThresholdSeconds,
    nowEpochSeconds: params.nowEpochSeconds ?? NOW,
  });

describe('judgeWorkerLaunchFleetState', () => {
  it('judges each launch state from the launch record and the host reads', () => {
    const cases: Array<{
      name: string;
      input: Parameters<typeof judge>[0];
      expected: unknown;
    }> = [
      {
        name: 'no record, every host answered, nothing running: legacy orphan path',
        input: {
          latestRecord: null,
          hostStates: { [HOST]: reachable(), [OTHER_HOST]: reachable() },
        },
        expected: { kind: 'legacyOrphan' },
      },
      {
        name: 'no record and one host unreachable: the issue is left alone',
        input: {
          latestRecord: null,
          hostStates: { [HOST]: reachable(), [OTHER_HOST]: unknown },
        },
        expected: { kind: 'noAction' },
      },
      {
        name: 'no record and the issue runs on a reachable host: alive',
        input: {
          latestRecord: null,
          hostStates: {
            [HOST]: reachable({ runningIssueUrls: [ISSUE_URL] }),
            [OTHER_HOST]: reachable(),
          },
        },
        expected: { kind: 'noAction' },
      },
      {
        name: 'no record and the issue runs on the host with an unreachable host elsewhere: alive',
        input: {
          latestRecord: null,
          hostStates: {
            [HOST]: reachable({ runningIssueUrls: [ISSUE_URL] }),
            [OTHER_HOST]: unknown,
          },
        },
        expected: { kind: 'noAction' },
      },
      {
        name: 'no configured host: nothing is judged',
        input: {
          latestRecord: record(),
          configuredHostNames: [],
          hostStates: {},
        },
        expected: { kind: 'noAction' },
      },
      {
        name: 'settled record: nothing more is done for it',
        input: {
          latestRecord: record({ settlement: 'failedCounted' }),
          hostStates: {
            [HOST]: reachable({
              launches: [
                awLaunch({
                  endedAt: '2027-01-15T07:00:00Z',
                  endReason: 'workerExited',
                  exitCode: 0,
                }),
              ],
            }),
          },
        },
        expected: { kind: 'noAction' },
      },
      {
        name: 'record host was removed from the host list: fleet interruption',
        input: {
          latestRecord: record(),
          configuredHostNames: [OTHER_HOST],
          hostStates: {},
        },
        expected: { kind: 'fleetInterrupted', launchId: LAUNCH_ID },
      },
      {
        name: 'record host unreachable: no action (no status change, no restart)',
        input: {
          latestRecord: record(),
          hostStates: { [HOST]: unknown, [OTHER_HOST]: reachable() },
        },
        expected: { kind: 'noAction' },
      },
      {
        name: 'no aw record yet and still inside the grace period: no action',
        input: {
          latestRecord: record({
            hostName: null,
            launchedAt: new Date((NOW - 60) * 1000).toISOString(),
          }),
          hostStates: { [HOST]: reachable(), [OTHER_HOST]: reachable() },
        },
        expected: { kind: 'noAction' },
      },
      {
        name: 'no aw record past the grace period and nothing running: legacy orphan',
        input: {
          latestRecord: record({
            hostName: null,
            launchedAt: new Date(
              (NOW - STALE_THRESHOLD_SECONDS) * 1000,
            ).toISOString(),
          }),
          hostStates: { [HOST]: reachable(), [OTHER_HOST]: reachable() },
        },
        expected: { kind: 'legacyOrphan' },
      },
      {
        name: 'configured host is unknown and launch was not found: no action',
        input: {
          latestRecord: record({ hostName: null }),
          hostStates: {
            [HOST]: reachable(),
            [OTHER_HOST]: unknown,
          },
        },
        expected: { kind: 'noAction' },
      },
      {
        name: 'launch is found on another reachable host: returns that host and boot ID',
        input: {
          latestRecord: record({ hostName: null }),
          hostStates: {
            [HOST]: reachable(),
            [OTHER_HOST]: reachable({ launches: [awLaunch()] }),
          },
        },
        expected: {
          kind: 'noAction',
          hostName: OTHER_HOST,
          hostBootId: BOOT,
        },
      },
      {
        name: 'launch is not found but the issue runs on a reachable host: no action',
        input: {
          latestRecord: record({ hostName: null }),
          hostStates: {
            [HOST]: reachable(),
            [OTHER_HOST]: reachable({ runningIssueUrls: [ISSUE_URL] }),
          },
        },
        expected: { kind: 'noAction' },
      },
      {
        name: 'host boot ID changed since the launch: fleet interruption',
        input: {
          latestRecord: record(),
          hostStates: {
            [HOST]: reachable({
              bootId: 'boot-after-restart',
              launches: [awLaunch()],
            }),
          },
        },
        expected: { kind: 'fleetInterrupted', launchId: LAUNCH_ID },
      },
      {
        name: 'live worker with the same boot ID: alive',
        input: {
          latestRecord: record(),
          hostStates: { [HOST]: reachable({ launches: [awLaunch()] }) },
        },
        expected: { kind: 'noAction' },
      },
      {
        name: 'live worker whose log stopped changing past the threshold: counted as a worker failure',
        input: {
          latestRecord: record(),
          hostStates: {
            [HOST]: reachable({
              launches: [
                awLaunch({
                  logLastModifiedEpochSeconds:
                    NOW - STALE_THRESHOLD_SECONDS - 1,
                }),
              ],
            }),
          },
        },
        expected: { kind: 'workerFailed', launchId: LAUNCH_ID },
      },
      {
        name: 'live worker with a stale log while the stale check is disabled: alive',
        input: {
          latestRecord: record(),
          staleLogThresholdSeconds: null,
          hostStates: {
            [HOST]: reachable({
              launches: [
                awLaunch({ logLastModifiedEpochSeconds: NOW - 999999 }),
              ],
            }),
          },
        },
        expected: { kind: 'noAction' },
      },
      {
        name: 'process gone without an end record on the same boot: counted as a worker failure',
        input: {
          latestRecord: record(),
          hostStates: {
            [HOST]: reachable({
              launches: [awLaunch({ liveProcessStartTime: null })],
            }),
          },
        },
        expected: { kind: 'workerFailed', launchId: LAUNCH_ID },
      },
      {
        name: 'ended by a stop signal: fleet interruption',
        input: {
          latestRecord: record(),
          hostStates: {
            [HOST]: reachable({
              launches: [
                awLaunch({
                  endedAt: '2027-01-15T07:55:00Z',
                  endReason: 'stoppedBySignal',
                  exitCode: 129,
                }),
              ],
            }),
          },
        },
        expected: { kind: 'fleetInterrupted', launchId: LAUNCH_ID },
      },
      {
        name: 'ended because the API proxy was unreachable: fleet interruption',
        input: {
          latestRecord: record(),
          hostStates: {
            [HOST]: reachable({
              launches: [
                awLaunch({
                  endedAt: '2027-01-15T07:55:00Z',
                  endReason: 'apiProxyUnreachable',
                  exitCode: 1,
                }),
              ],
            }),
          },
        },
        expected: { kind: 'fleetInterrupted', launchId: LAUNCH_ID },
      },
      {
        name: 'launch refused at the spawn gate: not started',
        input: {
          latestRecord: record(),
          hostStates: {
            [HOST]: reachable({
              launches: [
                awLaunch({
                  endedAt: '2027-01-15T07:55:00Z',
                  endReason: 'launchRefused',
                  exitCode: 75,
                }),
              ],
            }),
          },
        },
        expected: { kind: 'notStarted', launchId: LAUNCH_ID },
      },
      {
        name: 'worker exited by itself with status 0: counted as a worker failure',
        input: {
          latestRecord: record(),
          hostStates: {
            [HOST]: reachable({
              launches: [
                awLaunch({
                  endedAt: '2027-01-15T07:55:00Z',
                  endReason: 'workerExited',
                  exitCode: 0,
                }),
              ],
            }),
          },
        },
        expected: { kind: 'workerFailed', launchId: LAUNCH_ID },
      },
      {
        name: 'worker timed out: counted as a worker failure',
        input: {
          latestRecord: record(),
          hostStates: {
            [HOST]: reachable({
              launches: [
                awLaunch({
                  endedAt: '2027-01-15T07:55:00Z',
                  endReason: 'workerTimedOut',
                  exitCode: 124,
                }),
              ],
            }),
          },
        },
        expected: { kind: 'workerFailed', launchId: LAUNCH_ID },
      },
    ];
    for (const testCase of cases) {
      expect({ name: testCase.name, judgement: judge(testCase.input) }).toEqual(
        {
          name: testCase.name,
          judgement: testCase.expected,
        },
      );
    }
  });
});
