import { LocalCommandRunner } from '../../domain/usecases/adapter-interfaces/LocalCommandRunner';
import {
  parseJsonObject,
  readNullableNumberField,
  readNullableStringField,
  readStringField,
} from './parseJsonFields';
import {
  WorkerHost,
  WorkerHostAwLaunch,
  WorkerHostLivenessReading,
  WorkerLaunchLivenessRepository,
} from '../../domain/usecases/adapter-interfaces/WorkerLaunchLivenessRepository';

const SSH_TIMEOUT_MILLISECONDS = 60_000;

/**
 * Runs once per host, in one connection. The script prints tab-separated lines:
 *   BOOT<TAB><boot id>
 *   NOW<TAB><epoch seconds>
 *   LAUNCH<TAB><aw launch record JSON><TAB><live pid start time><TAB><log mtime epoch>
 *   OWNER<TAB><issue URL of a running `Take ownership of` process>
 */
export const WORKER_HOST_STATE_SCRIPT = [
  'printf "BOOT\\t%s\\n" "$(cat /proc/sys/kernel/random/boot_id)" || exit 3',
  'printf "NOW\\t%s\\n" "$(date +%s)"',
  'D="${TDPM_LAUNCH_RECORD_DIRECTORY:-${XDG_STATE_HOME:-$HOME/.local/state}/aw-launches}"',
  'for f in "$D"/*.json; do',
  '  [ -f "$f" ] || continue',
  '  rec=$(tr -d \'\\n\\t\' < "$f")',
  `  pid=$(printf '%s' "$rec" | sed -n 's/.*"pid":\\([0-9][0-9]*\\).*/\\1/p')`,
  `  lp=$(printf '%s' "$rec" | sed -n 's/.*"logFilePath":"\\([^"]*\\)".*/\\1/p')`,
  '  st=""',
  `  [ -n "$pid" ] && st=$(sed 's/.*) //' "/proc/$pid/stat" 2>/dev/null | awk '{print $20}')`,
  '  mt=""',
  '  [ -n "$lp" ] && mt=$(stat -c %Y "$lp" 2>/dev/null)',
  '  printf "LAUNCH\\t%s\\t%s\\t%s\\n" "$rec" "$st" "$mt"',
  'done',
  `ps -eo args= 2>/dev/null | sed -n 's/.*Take ownership of \\(https:[^ ]*\\).*/OWNER\\t\\1/p'`,
].join('\n');

export class SshWorkerLaunchLivenessRepository implements WorkerLaunchLivenessRepository {
  constructor(
    private readonly localCommandRunner: LocalCommandRunner,
    private readonly launchRecordDirectoryPath: string = '${XDG_STATE_HOME:-$HOME/.local/state}/tdpm/worker-launches',
  ) {}

  readLaunchLiveness = async (
    host: WorkerHost,
  ): Promise<WorkerHostLivenessReading> => {
    let result: { stdout: string; stderr: string; exitCode: number };
    try {
      const encodedScript = Buffer.from(WORKER_HOST_STATE_SCRIPT).toString(
        'base64',
      );
      const command = `TDPM_LAUNCH_RECORD_DIRECTORY=${shellSingleQuoted(this.launchRecordDirectoryPath)}; echo ${encodedScript} | base64 -d | sh`;
      result = await this.localCommandRunner.runCommand(
        host.name === 'local' ? 'sh' : 'ssh',
        host.name === 'local'
          ? ['-c', command]
          : [
              '-o',
              'BatchMode=yes',
              '-o',
              'ConnectTimeout=10',
              '-p',
              String(host.port),
              `${host.user}@${host.address}`,
              command,
            ],
        { timeout: SSH_TIMEOUT_MILLISECONDS },
      );
    } catch (error) {
      return { kind: 'unknown', reason: `ssh failed: ${String(error)}` };
    }
    if (result.exitCode !== 0) {
      return {
        kind: 'unknown',
        reason: `ssh exited with ${result.exitCode}`,
      };
    }
    return parseLaunchLivenessOutput(result.stdout);
  };
}

const shellSingleQuoted = (value: string): string =>
  `'${value.replace(/'/g, `'\\''`)}'`;

export const parseLaunchLivenessOutput = (
  stdout: string,
): WorkerHostLivenessReading => {
  let bootId: string | null = null;
  let nowEpochSeconds: number | null = null;
  const launches: WorkerHostAwLaunch[] = [];
  const runningIssueUrls: string[] = [];
  for (const line of stdout.split('\n')) {
    const [tag, ...fields] = line.split('\t');
    if (tag === 'BOOT' && fields[0]) {
      bootId = fields[0];
    } else if (tag === 'NOW' && fields[0]) {
      nowEpochSeconds = Number(fields[0]);
    } else if (tag === 'LAUNCH' && fields[0]) {
      launches.push(toAwLaunch(fields));
    } else if (tag === 'OWNER' && fields[0]) {
      runningIssueUrls.push(fields[0]);
    }
  }
  if (bootId === null || nowEpochSeconds === null) {
    return { kind: 'unknown', reason: 'host did not report its boot id' };
  }
  return {
    kind: 'reachable',
    bootId,
    nowEpochSeconds,
    launches,
    runningIssueUrls,
  };
};

const toAwLaunch = (fields: string[]): WorkerHostAwLaunch => {
  const object = parseJsonObject(fields[0]);
  const pidStartTime = object.pidStartTime;
  const logMtime = fields[2] ? Number(fields[2]) : null;
  return {
    launchId: readStringField(object, 'launchId'),
    issueUrl: readStringField(object, 'issueUrl'),
    bootId: readStringField(object, 'bootId'),
    pid: readNullableNumberField(object, 'pid'),
    pidStartTime:
      typeof pidStartTime === 'number' || typeof pidStartTime === 'string'
        ? String(pidStartTime)
        : null,
    liveProcessStartTime: fields[1] ? fields[1] : null,
    endedAt: readNullableStringField(object, 'endedAt'),
    endReason: readNullableStringField(object, 'endReason'),
    exitCode: readNullableNumberField(object, 'exitCode'),
    logLastModifiedEpochSeconds: logMtime,
  };
};
