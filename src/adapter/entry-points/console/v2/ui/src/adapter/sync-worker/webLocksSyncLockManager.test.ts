import { describe, expect, it } from 'vitest';
import type { SyncLockManager } from '../../usecase/adapter-interface/syncLockManager';
import { createWebLocksSyncLockManager } from './webLocksSyncLockManager';

type LockRequest = (
  name: string,
  callback: () => Promise<void>,
) => Promise<void>;

const createLocks = () => {
  const names: string[] = [];
  const callbacks = new Map<string, Array<() => Promise<void>>>();
  const locks: {
    request: LockRequest;
    names: string[];
    runNext: (name: string) => Promise<void>;
  } = {
    names,
    request: async (name, callback) => {
      names.push(name);
      const queue = callbacks.get(name) ?? [];
      queue.push(callback);
      callbacks.set(name, queue);
      return callback();
    },
    runNext: async (name) => {
      const callback = callbacks.get(name)?.shift();
      if (!callback) throw new Error('No queued callback');
      await callback();
    },
  };
  return locks;
};

describe('createWebLocksSyncLockManager', () => {
  it('passes the lock name and runs the task inside the request callback', async () => {
    const locks = createLocks();
    const manager: SyncLockManager = createWebLocksSyncLockManager(locks);
    const events: string[] = [];
    await manager.runExclusively('project:p', async () => {
      events.push('task');
    });
    expect(locks.names).toEqual(['project:p']);
    expect(events).toEqual(['task']);
  });

  it('resolves with the task result and rejects with the task error', async () => {
    const locks = createLocks();
    const manager = createWebLocksSyncLockManager(locks);
    const result = await manager.runExclusively('p', async () => undefined);
    expect(result).toBeUndefined();
    const failure = new Error('task failed');
    await expect(
      manager.runExclusively('p', async () => {
        throw failure;
      }),
    ).rejects.toBe(failure);
  });
});
