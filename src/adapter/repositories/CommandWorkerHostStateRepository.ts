import * as os from 'os';
import * as path from 'path';
import type { LocalCommandRunner } from '../../domain/usecases/adapter-interfaces/LocalCommandRunner';
import type {
  LocalWorkerLaunchHostTarget,
  RemoteWorkerLaunchHostTarget,
  WorkerHostStateRepository,
  WorkerLaunchHostTarget,
} from '../../domain/usecases/adapter-interfaces/WorkerHostStateRepository';
import type { WorkerHostStateReading } from '../../domain/usecases/workerLaunchHostSelection';

const HOST_STATE_COMMAND_TIMEOUT_MS = 150000;
const SSH_CONNECT_TIMEOUT_SECONDS = 120;
const SSH_CONTROL_PERSIST_SECONDS = 600;
const SSH_CONTROL_PATH = path.join(os.tmpdir(), 'tdpm-worker-host-ssh-%C');
const DEFAULT_RUN_QUEUE_STATE_PATH_EXPRESSION =
  '"${XDG_RUNTIME_DIR:-/run/user/$(id -u)}/cpu-runqueue.state"';

const shellSingleQuoted = (value: string): string =>
  `'${value.replace(/'/g, `'\\''`)}'`;

export const buildWorkerHostStateScript = (
  runQueueStateFilePath: string | null,
  tdpmBin?: string,
): string =>
  [
    `rq=${runQueueStateFilePath === null ? DEFAULT_RUN_QUEUE_STATE_PATH_EXPRESSION : shellSingleQuoted(runQueueStateFilePath)}`,
    `printf 'memAvailableKib=%s\\n' "$(awk '/^MemAvailable:/{print $2}' /proc/meminfo 2>/dev/null)"`,
    `printf 'rootAvailableKib=%s\\n' "$(df -Pk / 2>/dev/null | awk 'NR==2{print $4}')"`,
    `printf 'homeAvailableKib=%s\\n' "$(df -Pk "$HOME" 2>/dev/null | awk 'NR==2{print $4}')"`,
    `printf 'runQueueStateLine=%s\\n' "$(head -n 1 "$rq" 2>/dev/null)"`,
    `printf 'bootId=%s\\n' "$(cat /proc/sys/kernel/random/boot_id 2>/dev/null)"`,
    `tdpm_current="${tdpmBin?.split('/node_modules/.bin/')[0] ?? '$HOME/.local/share/tdpm'}/current"`,
    `tdpm_target=$(readlink "$tdpm_current" 2>/dev/null || true)`,
    `printf 'tdpmVersion=%s\\n' "$([ -n "$tdpm_target" ] && basename "$tdpm_target" 2>/dev/null || true)"`,
  ].join('\n');

const parseKeyValueLines = (stdout: string): Map<string, string> => {
  const values = new Map<string, string>();
  for (const line of stdout.split('\n')) {
    const separator = line.indexOf('=');
    if (separator <= 0) continue;
    values.set(line.slice(0, separator), line.slice(separator + 1));
  }
  return values;
};

const numberOrNull = (value: string | undefined): number | null => {
  if (value === undefined || value.trim() === '') return null;
  const parsed = Number(value.trim());
  return Number.isFinite(parsed) ? parsed : null;
};

export const parseWorkerHostStateOutput = (
  stdout: string,
): WorkerHostStateReading => {
  const values = parseKeyValueLines(stdout);
  const runQueueStateLine = values.get('runQueueStateLine')?.trim() ?? '';
  return {
    reachable: true,
    availableMemoryKib: numberOrNull(values.get('memAvailableKib')),
    rootAvailableKib: numberOrNull(values.get('rootAvailableKib')),
    homeAvailableKib: numberOrNull(values.get('homeAvailableKib')),
    runQueueStateLine: runQueueStateLine === '' ? null : runQueueStateLine,
    liveSessionCount: null,
    bootId: values.get('bootId')?.trim() || null,
    tdpmVersion: values.get('tdpmVersion')?.trim() || null,
  };
};

const UNREACHABLE: WorkerHostStateReading = {
  reachable: false,
  availableMemoryKib: null,
  rootAvailableKib: null,
  homeAvailableKib: null,
  runQueueStateLine: null,
  liveSessionCount: null,
  bootId: null,
  tdpmVersion: null,
};

export class CommandWorkerHostStateRepository implements WorkerHostStateRepository {
  constructor(private readonly localCommandRunner: LocalCommandRunner) {}

  readWorkerHostState = async (
    target: WorkerLaunchHostTarget,
  ): Promise<WorkerHostStateReading> => {
    try {
      return target.kind === 'local'
        ? await this.readLocal(target)
        : await this.readRemote(target);
    } catch {
      return UNREACHABLE;
    }
  };

  private readLocal = async (
    target: LocalWorkerLaunchHostTarget,
  ): Promise<WorkerHostStateReading> => {
    const script = buildWorkerHostStateScript(target.runQueueStateFilePath);
    const state = await this.localCommandRunner.runCommand(
      'sh',
      ['-c', script],
      {
        timeout: HOST_STATE_COMMAND_TIMEOUT_MS,
      },
    );
    if (state.exitCode !== 0) return UNREACHABLE;
    const reading = parseWorkerHostStateOutput(state.stdout);
    if (target.liveSessionCountCommand === null) return reading;
    const count = await this.localCommandRunner.runCommand(
      'sh',
      ['-c', target.liveSessionCountCommand],
      { timeout: HOST_STATE_COMMAND_TIMEOUT_MS },
    );
    const liveSessionCount = numberOrNull(count.stdout);
    if (
      count.exitCode !== 0 ||
      liveSessionCount === null ||
      !Number.isInteger(liveSessionCount) ||
      liveSessionCount < 0
    ) {
      return UNREACHABLE;
    }
    return { ...reading, liveSessionCount };
  };

  private readRemote = async (
    target: RemoteWorkerLaunchHostTarget,
  ): Promise<WorkerHostStateReading> => {
    const script = buildWorkerHostStateScript(null, target.tdpmBin);
    const state = await this.localCommandRunner.runCommand(
      'ssh',
      [
        '-o',
        'BatchMode=yes',
        '-o',
        `ConnectTimeout=${SSH_CONNECT_TIMEOUT_SECONDS}`,
        '-o',
        'ControlMaster=auto',
        '-o',
        `ControlPersist=${SSH_CONTROL_PERSIST_SECONDS}`,
        '-o',
        `ControlPath=${SSH_CONTROL_PATH}`,
        '-p',
        String(target.port),
        `${target.user}@${target.address}`,
        script,
      ],
      { timeout: HOST_STATE_COMMAND_TIMEOUT_MS },
    );
    if (state.exitCode !== 0) return UNREACHABLE;
    return parseWorkerHostStateOutput(state.stdout);
  };
}
