import type {
  WorkerHostStateRepository,
  WorkerLaunchHostTarget,
} from './adapter-interfaces/WorkerHostStateRepository';
import { SelectWorkerLaunchHostUseCase } from './SelectWorkerLaunchHostUseCase';
import {
  DEFAULT_WORKER_LAUNCH_SETTINGS,
  type WorkerHostStateReading,
} from './workerLaunchHostSelection';

const NOW = 2_000_000;
const HEALTHY: WorkerHostStateReading = {
  reachable: true,
  availableMemoryKib: 36864 * 1024,
  rootAvailableKib: 5 * 1024 * 1024,
  homeAvailableKib: 1024 * 1024,
  runQueueStateLine: null,
  liveSessionCount: null,
};

const remote = (name: string): WorkerLaunchHostTarget => ({
  kind: 'remote',
  name,
  address: `${name}.example.invalid`,
  port: 22,
  user: 'worker',
});
const localTarget: WorkerLaunchHostTarget = {
  kind: 'local',
  name: 'local',
  liveSessionCountCommand: null,
  runQueueStateFilePath: null,
};

const runQueueWithMean = (mean: number): string =>
  `${NOW} 0 0 0 0 0 0 0 ${mean} 0 0 ok 0 0 0 0`;

const buildUseCase = (
  readings: Record<string, Partial<WorkerHostStateReading>>,
  options: { localOnly?: boolean } = {},
) => {
  const readOrder: string[] = [];
  const stateRepository: WorkerHostStateRepository = {
    readWorkerHostState: jest.fn(async (target) => {
      const name = target.kind === 'local' ? 'local' : target.name;
      readOrder.push(name);
      return { ...HEALTHY, ...(readings[name] ?? {}) };
    }),
  };
  const useCase = new SelectWorkerLaunchHostUseCase({
    settings: DEFAULT_WORKER_LAUNCH_SETTINGS,
    remoteTargets: [remote('remote-a'), remote('remote-b')],
    localTarget,
    stateRepository,
    nowEpochSeconds: () => NOW,
    priorityDispatch: false,
  });
  return { useCase, readOrder, options };
};

describe('SelectWorkerLaunchHostUseCase', () => {
  it('uses remote hosts in table order before the main machine', async () => {
    const { useCase, readOrder } = buildUseCase({});
    const selection = await useCase.select({
      localOnly: false,
      excludedHostNames: [],
    });
    expect(selection).toEqual({ launchHost: 'remote-a', refusals: [] });
    expect(readOrder).toEqual(['remote-a']);
  });

  it('keeps the same order whatever the waiting counts are', async () => {
    const busyRemote = {
      runQueueStateLine: runQueueWithMean(500),
    };
    const idleRemote = { runQueueStateLine: runQueueWithMean(0) };
    const idleLocal = { runQueueStateLine: runQueueWithMean(0) };
    const { useCase } = buildUseCase({
      'remote-a': busyRemote,
      'remote-b': idleRemote,
      local: idleLocal,
    });
    const selection = await useCase.select({
      localOnly: false,
      excludedHostNames: [],
    });
    expect(selection.launchHost).toBe('remote-a');
  });

  it('falls through to the main machine only when no remote host is eligible', async () => {
    const { useCase, readOrder } = buildUseCase({
      'remote-a': { availableMemoryKib: 1 },
      'remote-b': { reachable: false },
    });
    const selection = await useCase.select({
      localOnly: false,
      excludedHostNames: [],
    });
    expect(selection).toEqual({
      launchHost: 'local',
      refusals: [
        { host: 'remote-a', reasons: ['memory'] },
        { host: 'remote-b', reasons: ['unreachable'] },
      ],
    });
    expect(readOrder).toEqual(['remote-a', 'remote-b', 'local']);
  });

  it('returns null with every refusal when no host is eligible', async () => {
    const { useCase } = buildUseCase({
      'remote-a': { reachable: false },
      'remote-b': { reachable: false },
      local: { runQueueStateLine: runQueueWithMean(601) },
    });
    const selection = await useCase.select({
      localOnly: false,
      excludedHostNames: [],
    });
    expect(selection.launchHost).toBeNull();
    expect(selection.refusals).toHaveLength(3);
  });

  it('considers only the main machine for run-on:main-machine', async () => {
    const { useCase, readOrder } = buildUseCase({});
    const selection = await useCase.select({
      localOnly: true,
      excludedHostNames: [],
    });
    expect(selection.launchHost).toBe('local');
    expect(readOrder).toEqual(['local']);
  });

  it('skips a host listed as excluded without reading it', async () => {
    const { useCase, readOrder } = buildUseCase({});
    const selection = await useCase.select({
      localOnly: false,
      excludedHostNames: ['remote-a'],
    });
    expect(selection.launchHost).toBe('remote-b');
    expect(readOrder).toEqual(['remote-b']);
  });

  it('returns the selected host boot ID with the selection', async () => {
    const { useCase } = buildUseCase({});

    const selection = await useCase.select({
      localOnly: false,
      excludedHostNames: [],
    });

    expect(selection).toEqual({
      launchHost: 'remote-a',
      launchHostBootId: 'boot-remote-a',
      refusals: [],
    });
  });

  it('refuses a paused host without reading its state', async () => {
    const readWorkerHostState = jest.fn(async () => ({ ...HEALTHY }));
    const useCase = new SelectWorkerLaunchHostUseCase({
      settings: DEFAULT_WORKER_LAUNCH_SETTINGS,
      remoteTargets: [remote('remote-a')],
      localTarget,
      stateRepository: {
        readWorkerHostState,
      } as unknown as WorkerHostStateRepository,
      nowEpochSeconds: () => NOW,
      priorityDispatch: false,
      pauseStore: { pausedHostNames: () => ['remote-a'] },
    } as unknown as ConstructorParameters<
      typeof SelectWorkerLaunchHostUseCase
    >[0]);

    await expect(
      useCase.select({ localOnly: false, excludedHostNames: [] }),
    ).resolves.toEqual({
      launchHost: 'local',
      refusals: [{ host: 'remote-a', reasons: ['paused'] }],
    });
    expect(readWorkerHostState).not.toHaveBeenCalledWith(
      expect.objectContaining({ name: 'remote-a' }),
    );
  });

  it('refuses a remote host whose TDPM version differs from this machine', async () => {
    const useCase = new SelectWorkerLaunchHostUseCase({
      settings: DEFAULT_WORKER_LAUNCH_SETTINGS,
      remoteTargets: [remote('remote-a')],
      localTarget,
      stateRepository: {
        readWorkerHostState: jest.fn(async () => ({
          ...HEALTHY,
          tdpmVersion: '2.311.0',
          bootId: 'boot-remote-a',
        })),
      } as unknown as WorkerHostStateRepository,
      nowEpochSeconds: () => NOW,
      priorityDispatch: false,
      tdpmVersion: '2.312.0',
    } as unknown as ConstructorParameters<
      typeof SelectWorkerLaunchHostUseCase
    >[0]);

    await expect(
      useCase.select({ localOnly: false, excludedHostNames: [] }),
    ).resolves.toEqual({
      launchHost: 'local',
      refusals: [{ host: 'remote-a', reasons: ['tdpmVersion'] }],
    });
  });
});
