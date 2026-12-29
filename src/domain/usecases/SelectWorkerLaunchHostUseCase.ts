import type {
  WorkerHostStateRepository,
  WorkerLaunchHostTarget,
} from './adapter-interfaces/WorkerHostStateRepository';
import type {
  WorkerLaunchHostSelection,
  WorkerLaunchHostSelector,
} from './adapter-interfaces/WorkerLaunchHostSelector';
import {
  evaluateWorkerLaunchHost,
  type WorkerLaunchSettings,
} from './workerLaunchHostSelection';

export const LOCAL_WORKER_LAUNCH_HOST_NAME = 'local';

export class SelectWorkerLaunchHostUseCase implements WorkerLaunchHostSelector {
  constructor(
    private readonly params: {
      settings: WorkerLaunchSettings;
      remoteTargets: WorkerLaunchHostTarget[];
      localTarget: WorkerLaunchHostTarget;
      stateRepository: WorkerHostStateRepository;
      nowEpochSeconds: () => number;
      priorityDispatch: boolean;
      pauseStore?: { pausedHostNames(nowEpochSeconds: number): string[] };
      tdpmVersion?: string;
    },
  ) {}

  select = async (params: {
    localOnly: boolean;
    excludedHostNames: string[];
  }): Promise<WorkerLaunchHostSelection> => {
    const candidates: WorkerLaunchHostTarget[] = params.localOnly
      ? [this.params.localTarget]
      : [...this.params.remoteTargets, this.params.localTarget];
    const refusals: WorkerLaunchHostSelection['refusals'] = [];
    for (const target of candidates) {
      const hostName =
        target.kind === 'local' ? LOCAL_WORKER_LAUNCH_HOST_NAME : target.name;
      if (params.excludedHostNames.includes(hostName)) continue;
      if (
        target.kind === 'remote' &&
        this.params.pauseStore
          ?.pausedHostNames(this.params.nowEpochSeconds())
          .includes(hostName)
      ) {
        refusals.push({ host: hostName, reasons: ['paused'] });
        continue;
      }
      const reading =
        await this.params.stateRepository.readWorkerHostState(target);
      const reasons = evaluateWorkerLaunchHost({
        isLocal: target.kind === 'local',
        reading,
        nowEpochSeconds: this.params.nowEpochSeconds(),
        settings: this.params.settings,
        priorityDispatch: this.params.priorityDispatch,
      });
      if (
        target.kind === 'remote' &&
        this.params.tdpmVersion !== undefined &&
        (reading.tdpmVersion ?? '') !== this.params.tdpmVersion
      ) {
        reasons.push('tdpmVersion');
      }
      if (reasons.length === 0) {
        return {
          launchHost: hostName,
          launchHostBootId: reading.bootId,
          refusals,
        };
      }
      refusals.push({ host: hostName, reasons });
    }
    return { launchHost: null, launchHostBootId: null, refusals };
  };
}
