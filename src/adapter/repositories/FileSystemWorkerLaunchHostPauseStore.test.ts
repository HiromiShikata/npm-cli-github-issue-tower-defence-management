import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { FileSystemWorkerLaunchHostPauseStore } from './FileSystemWorkerLaunchHostPauseStore';

describe('FileSystemWorkerLaunchHostPauseStore', () => {
  let directory: string;

  beforeEach(() => {
    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'tdpm-pause-test-'));
  });

  afterEach(() => fs.rmSync(directory, { recursive: true, force: true }));

  it('lists a host only until its pause ends, and reads a fresh store as empty', () => {
    const store = new FileSystemWorkerLaunchHostPauseStore(directory);
    expect(store.pausedHostNames(1000)).toEqual([]);

    store.pause('remote-a', 2000);
    expect(store.pausedHostNames(1999)).toEqual(['remote-a']);
    expect(store.pausedHostNames(2000)).toEqual([]);
  });

  it('keeps each host pause separate and round-trips a name with a reserved character', () => {
    const store = new FileSystemWorkerLaunchHostPauseStore(directory);
    store.pause('remote-a', 5000);
    store.pause('local', 5000);
    store.pause('name with/slash', 5000);

    expect(store.pausedHostNames(1000).sort()).toEqual(
      ['local', 'name with/slash', 'remote-a'].sort(),
    );
  });

  it('a second process reading the same directory sees the pause', () => {
    new FileSystemWorkerLaunchHostPauseStore(directory).pause('remote-a', 9000);
    expect(
      new FileSystemWorkerLaunchHostPauseStore(directory).pausedHostNames(1000),
    ).toEqual(['remote-a']);
  });
});
