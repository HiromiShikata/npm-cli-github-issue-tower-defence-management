import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { DEFAULT_WORKER_LAUNCH_SETTINGS } from '../../../domain/usecases/workerLaunchHostSelection';
import type { LocalCommandRunner } from '../../../domain/usecases/adapter-interfaces/LocalCommandRunner';
import {
  createWorkerLaunchHostSelection,
  defaultWorkerLaunchFleetConfig,
  loadWorkerLaunchFleetConfig,
} from './workerLaunchHostWiring';

describe('loadWorkerLaunchFleetConfig', () => {
  let directory: string;

  beforeEach(() => {
    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'tdpm-config-test-'));
  });

  afterEach(() => fs.rmSync(directory, { recursive: true, force: true }));

  const writeFleetConfig = (text: string): string => {
    const file = path.join(directory, 'fleet.config.yaml');
    fs.writeFileSync(file, text);
    return file;
  };

  it('uses only the main machine with the built-in values when no fleet config is given', () => {
    expect(loadWorkerLaunchFleetConfig(null)).toEqual(
      defaultWorkerLaunchFleetConfig(),
    );
  });

  it('uses only the main machine when the workerLaunch section is absent', () => {
    const file = writeFleetConfig('other: 1\n');
    expect(loadWorkerLaunchFleetConfig(file).remoteTargets).toEqual([]);
    expect(loadWorkerLaunchFleetConfig(file).settings).toEqual(
      DEFAULT_WORKER_LAUNCH_SETTINGS,
    );
  });

  it('reads the remote hosts in file order from the host list next to the fleet config', () => {
    fs.writeFileSync(
      path.join(directory, 'worker-hosts.yaml'),
      'hosts:\n  - name: remote-a\n    address: remote-a.example.invalid\n    port: 22\n    user: worker\n  - name: remote-b\n    address: remote-b.example.invalid\n    port: 2222\n    user: worker\n',
    );
    const file = writeFleetConfig(
      'workerLaunch:\n  workerHostsFilePath: worker-hosts.yaml\n  maximumMeanWaitingTasksPerCpu: 600\n  localHost:\n    liveSessionCountCommand: count-live\n',
    );
    const config = loadWorkerLaunchFleetConfig(file);
    expect(config.remoteTargets.map(({ name, port }) => [name, port])).toEqual([
      ['remote-a', 22],
      ['remote-b', 2222],
    ]);
    expect(config.remoteTargets[0]).toMatchObject({ kind: 'remote' });
    expect(config.localTarget.liveSessionCountCommand).toBe('count-live');
  });

  it('rejects a non-numeric value with the key that holds it', () => {
    const file = writeFleetConfig(
      'workerLaunch:\n  minimumAvailableMemoryMib: lots\n',
    );
    expect(() => loadWorkerLaunchFleetConfig(file)).toThrow(
      /workerLaunch.minimumAvailableMemoryMib/,
    );
  });
});

describe('createWorkerLaunchHostSelection', () => {
  it('returns the selector, the host lock, and the pause store used by a launch', () => {
    const localCommandRunner = {
      runCommand: jest.fn(),
    } as unknown as LocalCommandRunner;
    const ports = createWorkerLaunchHostSelection({
      fleetConfigFilePath: null,
      localCommandRunner,
      priorityDispatch: false,
    });

    expect(ports.selector.select).toEqual(expect.any(Function));
    expect(ports.lock.acquire).toEqual(expect.any(Function));
    expect(ports.pauseStore.pausedHostNames).toEqual(expect.any(Function));
    expect(ports.pauseStore.pause).toEqual(expect.any(Function));
  });
});
