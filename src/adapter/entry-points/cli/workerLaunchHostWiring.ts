import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import YAML from 'yaml';
import type { LocalCommandRunner } from '../../../domain/usecases/adapter-interfaces/LocalCommandRunner';
import type { WorkerLaunchHostPorts } from '../../../domain/usecases/StartPreparationUseCase';
import type {
  LocalWorkerLaunchHostTarget,
  RemoteWorkerLaunchHostTarget,
} from '../../../domain/usecases/adapter-interfaces/WorkerHostStateRepository';
import {
  DEFAULT_WORKER_LAUNCH_SETTINGS,
  type WorkerLaunchSettings,
} from '../../../domain/usecases/workerLaunchHostSelection';
import { SelectWorkerLaunchHostUseCase } from '../../../domain/usecases/SelectWorkerLaunchHostUseCase';
import { CommandWorkerHostStateRepository } from '../../repositories/CommandWorkerHostStateRepository';
import { FileSystemWorkerLaunchHostLock } from '../../repositories/FileSystemWorkerLaunchHostLock';
import { FileSystemWorkerLaunchHostPauseStore } from '../../repositories/FileSystemWorkerLaunchHostPauseStore';
import { FileSystemAwRemoteWorkerLaunchHostPauseStore } from '../../repositories/FileSystemAwRemoteWorkerLaunchHostPauseStore';
import { defaultWorkerLaunchRecordDirectoryPath } from '../../repositories/FileSystemWorkerLaunchRecordRepository';
import { parseWorkerHostsYaml } from '../handlers/remoteMachineStatusWriter';

export const WORKER_LAUNCH_SECTION_KEY = 'workerLaunch';
export const WORKER_LAUNCH_HOST_LOCK_DIRECTORY_PATH = path.join(
  os.tmpdir(),
  'tdpm-worker-launch-host-locks',
);

export type WorkerLaunchFleetConfig = {
  settings: WorkerLaunchSettings;
  remoteTargets: RemoteWorkerLaunchHostTarget[];
  localTarget: LocalWorkerLaunchHostTarget;
  workerLaunchRecordDirectoryPath: string;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const numberFrom = (
  section: Record<string, unknown>,
  key: string,
  fallback: number,
  fleetConfigFilePath: string,
): number => {
  const value = section[key];
  if (value === undefined || value === null) return fallback;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new Error(
      `${WORKER_LAUNCH_SECTION_KEY}.${key} in ${fleetConfigFilePath} must be a non-negative number.`,
    );
  }
  return value;
};

const stringFrom = (
  section: Record<string, unknown>,
  key: string,
  fleetConfigFilePath: string,
): string | null => {
  const value = section[key];
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string' || value.trim() === '') {
    throw new Error(
      `${WORKER_LAUNCH_SECTION_KEY}.${key} in ${fleetConfigFilePath} must be a non-empty string.`,
    );
  }
  return value;
};

export const defaultWorkerLaunchFleetConfig = (): WorkerLaunchFleetConfig => ({
  settings: DEFAULT_WORKER_LAUNCH_SETTINGS,
  remoteTargets: [],
  localTarget: {
    kind: 'local',
    name: 'local',
    liveSessionCountCommand: null,
    runQueueStateFilePath: null,
  },
  workerLaunchRecordDirectoryPath: defaultWorkerLaunchRecordDirectoryPath(),
});

export const loadWorkerLaunchFleetConfig = (
  fleetConfigFilePath: string | null,
): WorkerLaunchFleetConfig => {
  if (fleetConfigFilePath === null) return defaultWorkerLaunchFleetConfig();
  const parsed: unknown = YAML.parse(
    fs.readFileSync(fleetConfigFilePath, 'utf8'),
  );
  if (!isRecord(parsed) || !isRecord(parsed[WORKER_LAUNCH_SECTION_KEY])) {
    return defaultWorkerLaunchFleetConfig();
  }
  const section = parsed[WORKER_LAUNCH_SECTION_KEY];
  const localSection = isRecord(section.localHost) ? section.localHost : {};
  const settings: WorkerLaunchSettings = {
    maximumMeanWaitingTasksPerCpu: numberFrom(
      section,
      'maximumMeanWaitingTasksPerCpu',
      DEFAULT_WORKER_LAUNCH_SETTINGS.maximumMeanWaitingTasksPerCpu,
      fleetConfigFilePath,
    ),
    minimumAvailableMemoryMib: numberFrom(
      section,
      'minimumAvailableMemoryMib',
      DEFAULT_WORKER_LAUNCH_SETTINGS.minimumAvailableMemoryMib,
      fleetConfigFilePath,
    ),
    minimumRootAvailableBytes: numberFrom(
      section,
      'minimumRootAvailableBytes',
      DEFAULT_WORKER_LAUNCH_SETTINGS.minimumRootAvailableBytes,
      fleetConfigFilePath,
    ),
    minimumRemoteHomeAvailableBytes: numberFrom(
      section,
      'minimumRemoteHomeAvailableBytes',
      DEFAULT_WORKER_LAUNCH_SETTINGS.minimumRemoteHomeAvailableBytes,
      fleetConfigFilePath,
    ),
    reservedMemoryMibPerLiveSession: numberFrom(
      localSection,
      'reservedMemoryMibPerLiveSession',
      DEFAULT_WORKER_LAUNCH_SETTINGS.reservedMemoryMibPerLiveSession,
      fleetConfigFilePath,
    ),
    maximumReservedMemoryMib: numberFrom(
      localSection,
      'maximumReservedMemoryMib',
      DEFAULT_WORKER_LAUNCH_SETTINGS.maximumReservedMemoryMib,
      fleetConfigFilePath,
    ),
  };
  const workerLaunchRecordDirectoryPath =
    stringFrom(section, 'launchRecordDirectoryPath', fleetConfigFilePath) ??
    defaultWorkerLaunchRecordDirectoryPath();
  const hostsFilePath = stringFrom(
    section,
    'workerHostsFilePath',
    fleetConfigFilePath,
  );
  const remoteTargets: RemoteWorkerLaunchHostTarget[] =
    hostsFilePath === null
      ? []
      : parseWorkerHostsYaml(
          fs.readFileSync(
            path.resolve(path.dirname(fleetConfigFilePath), hostsFilePath),
            'utf8',
          ),
        ).map((host) => ({ kind: 'remote', ...host }));
  return {
    settings,
    remoteTargets,
    workerLaunchRecordDirectoryPath,
    localTarget: {
      kind: 'local',
      name: 'local',
      liveSessionCountCommand: stringFrom(
        localSection,
        'liveSessionCountCommand',
        fleetConfigFilePath,
      ),
      runQueueStateFilePath: stringFrom(
        section,
        'runQueueStateFilePath',
        fleetConfigFilePath,
      ),
    },
  };
};

export const createWorkerLaunchHostSelection = (params: {
  fleetConfigFilePath: string | null;
  localCommandRunner: LocalCommandRunner;
  priorityDispatch: boolean;
}): WorkerLaunchHostPorts => {
  const config = loadWorkerLaunchFleetConfig(params.fleetConfigFilePath);
  return {
    selector: new SelectWorkerLaunchHostUseCase({
      settings: config.settings,
      remoteTargets: config.remoteTargets,
      localTarget: config.localTarget,
      stateRepository: new CommandWorkerHostStateRepository(
        params.localCommandRunner,
      ),
      nowEpochSeconds: () => Math.floor(Date.now() / 1000),
      priorityDispatch: params.priorityDispatch,
      tdpmVersion: readTdpmVersion(),
      pauseStore: new FileSystemAwRemoteWorkerLaunchHostPauseStore(
        process.env.AW_REMOTE_STATE_DIR ??
          path.join(
            process.env.XDG_STATE_HOME ??
              path.join(os.homedir(), '.local', 'state'),
            'aw-remote',
          ),
      ),
    }),
    lock: new FileSystemWorkerLaunchHostLock(
      WORKER_LAUNCH_HOST_LOCK_DIRECTORY_PATH,
    ),
    pauseStore: new FileSystemWorkerLaunchHostPauseStore(
      WORKER_LAUNCH_HOST_LOCK_DIRECTORY_PATH,
    ),
  };
};

const readTdpmVersion = (): string => {
  const currentPath = path.join(
    process.env.TDPM_INSTALL_ROOT ??
      path.join(os.homedir(), '.local', 'share', 'tdpm'),
    'current',
  );
  try {
    return path.basename(fs.readlinkSync(currentPath));
  } catch {
    return '';
  }
};
