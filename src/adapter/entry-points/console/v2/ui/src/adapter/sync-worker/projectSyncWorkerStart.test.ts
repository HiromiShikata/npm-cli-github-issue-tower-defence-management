import { describe, expect, it } from 'vitest';
import type { ServerChangeStream } from '../../usecase/adapter-interface/serverChangeStream';
import type { SyncLockManager } from '../../usecase/adapter-interface/syncLockManager';
import { createInMemoryServerChangeStream } from '../../usecase/inMemoryServerChangeStream';
import { createInMemorySyncLockManager } from '../../usecase/inMemorySyncLockManager';
import { projectSyncWorkerStart } from './projectSyncWorkerStart';
import type {
  SyncWorkerSignal,
  SyncWorkerSignalSource,
  SyncWorkerTimer,
} from './syncWorkerSignal';

const settle = async () => {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
};

const createSignalSource = () => {
  const handlers = new Set<(signal: SyncWorkerSignal) => void>();
  const source: SyncWorkerSignalSource & {
    emit: (signal: SyncWorkerSignal) => void;
    listenerCount: () => number;
  } = {
    subscribe: (handler) => {
      handlers.add(handler);
      return () => handlers.delete(handler);
    },
    emit: (signal) => {
      for (const handler of [...handlers]) handler(signal);
    },
    listenerCount: () => handlers.size,
  };
  return source;
};

const createTimer = () => {
  const handlers = new Set<() => void>();
  const timer: SyncWorkerTimer & {
    tick: () => void;
    listenerCount: () => number;
    intervalMilliseconds: number | null;
  } = {
    intervalMilliseconds: null,
    every: (intervalMilliseconds, handler) => {
      timer.intervalMilliseconds = intervalMilliseconds;
      handlers.add(handler);
      return () => handlers.delete(handler);
    },
    tick: () => {
      for (const handler of [...handlers]) handler();
    },
    listenerCount: () => handlers.size,
  };
  return timer;
};

const startWorker = (
  dependencies: Partial<Parameters<typeof projectSyncWorkerStart>[0]> & {
    pjcode: string;
    lockManager: SyncLockManager;
    serverChangeStream: ServerChangeStream;
    signalSource: ReturnType<typeof createSignalSource>;
    timer: ReturnType<typeof createTimer>;
    runProjectSync: (pjcode: string) => Promise<void>;
  },
) =>
  projectSyncWorkerStart({
    reportError: () => undefined,
    ...dependencies,
  });

describe('projectSyncWorkerStart', () => {
  it('runs only one worker per project lock and does not block a different project', async () => {
    const lockManager = createInMemorySyncLockManager();
    const serverChangeStream = createInMemoryServerChangeStream();
    const firstSignals = createSignalSource();
    const secondSignals = createSignalSource();
    const firstTimer = createTimer();
    const secondTimer = createTimer();
    const calls: string[] = [];
    const first = startWorker({
      pjcode: 'p',
      lockManager,
      serverChangeStream,
      signalSource: firstSignals,
      timer: firstTimer,
      runProjectSync: async (pjcode) => {
        calls.push(`first-${pjcode}`);
      },
    });
    const second = startWorker({
      pjcode: 'p',
      lockManager,
      serverChangeStream,
      signalSource: secondSignals,
      timer: secondTimer,
      runProjectSync: async (pjcode) => {
        calls.push(`second-${pjcode}`);
      },
    });
    const other = startWorker({
      pjcode: 'q',
      lockManager,
      serverChangeStream,
      signalSource: createSignalSource(),
      timer: createTimer(),
      runProjectSync: async (pjcode) => {
        calls.push(`other-${pjcode}`);
      },
    });
    await settle();
    expect(calls).toEqual(['first-p', 'other-q']);
    expect(serverChangeStream.subscriberCount('p')).toBe(1);
    first.stop();
    await settle();
    expect(calls).toEqual(['first-p', 'other-q', 'second-p']);
    second.stop();
    other.stop();
  });

  it.each([
    {
      name: 'patch',
      emit: (
        stream: ReturnType<typeof createInMemoryServerChangeStream>,
        _source: ReturnType<typeof createSignalSource>,
        _timer: ReturnType<typeof createTimer>,
      ) => stream.emitPatch('p'),
    },
    {
      name: 'resync',
      emit: (
        stream: ReturnType<typeof createInMemoryServerChangeStream>,
        _source: ReturnType<typeof createSignalSource>,
        _timer: ReturnType<typeof createTimer>,
      ) => stream.emitResync('p'),
    },
    {
      name: 'online',
      emit: (
        _stream: ReturnType<typeof createInMemoryServerChangeStream>,
        source: ReturnType<typeof createSignalSource>,
        _timer: ReturnType<typeof createTimer>,
      ) => source.emit({ kind: 'online' }),
    },
    {
      name: 'visible again',
      emit: (
        _stream: ReturnType<typeof createInMemoryServerChangeStream>,
        source: ReturnType<typeof createSignalSource>,
        _timer: ReturnType<typeof createTimer>,
      ) => source.emit({ kind: 'visibleAgain' }),
    },
    {
      name: 'timer',
      emit: (
        _stream: ReturnType<typeof createInMemoryServerChangeStream>,
        _source: ReturnType<typeof createSignalSource>,
        timer: ReturnType<typeof createTimer>,
      ) => timer.tick(),
    },
  ])('runs a pass for a $name trigger', async ({ emit }) => {
    const stream = createInMemoryServerChangeStream();
    const source = createSignalSource();
    const timer = createTimer();
    let calls = 0;
    const worker = startWorker({
      pjcode: 'p',
      lockManager: createInMemorySyncLockManager(),
      serverChangeStream: stream,
      signalSource: source,
      timer,
      runProjectSync: async () => {
        calls += 1;
      },
    });
    await settle();
    emit(stream, source, timer);
    await settle();
    expect(calls).toBe(2);
    worker.stop();
  });

  it.each([1, 2, 5])(
    'coalesces %s triggers during a running pass into one further pass',
    async (triggerCount) => {
      const stream = createInMemoryServerChangeStream();
      const source = createSignalSource();
      const timer = createTimer();
      let calls = 0;
      let release!: () => void;
      const running = new Promise<void>((resolve) => {
        release = resolve;
      });
      const worker = startWorker({
        pjcode: 'p',
        lockManager: createInMemorySyncLockManager(),
        serverChangeStream: stream,
        signalSource: source,
        timer,
        runProjectSync: async () => {
          calls += 1;
          if (calls === 1) await running;
        },
      });
      await settle();
      for (let index = 0; index < triggerCount; index++) stream.emitPatch('p');
      await settle();
      expect(calls).toBe(1);
      release();
      await settle();
      expect(calls).toBe(2);
      worker.stop();
    },
  );

  it('reports a rejected pass and accepts a later trigger', async () => {
    const stream = createInMemoryServerChangeStream();
    const source = createSignalSource();
    const timer = createTimer();
    const failure = new Error('sync failed');
    const errors: unknown[] = [];
    let calls = 0;
    const worker = projectSyncWorkerStart({
      pjcode: 'p',
      lockManager: createInMemorySyncLockManager(),
      serverChangeStream: stream,
      signalSource: source,
      timer,
      reportError: (error) => errors.push(error),
      runProjectSync: async () => {
        calls += 1;
        if (calls === 1) throw failure;
      },
    });
    await settle();
    stream.emitPatch('p');
    await settle();
    expect(calls).toBe(2);
    expect(errors).toEqual([failure]);
    worker.stop();
  });

  it('stops every subscription and releases the lock', async () => {
    const lockManager = createInMemorySyncLockManager();
    const stream = createInMemoryServerChangeStream();
    const firstSource = createSignalSource();
    const firstTimer = createTimer();
    const secondSource = createSignalSource();
    const secondTimer = createTimer();
    let firstCalls = 0;
    let secondCalls = 0;
    const first = startWorker({
      pjcode: 'p',
      lockManager,
      serverChangeStream: stream,
      signalSource: firstSource,
      timer: firstTimer,
      runProjectSync: async () => {
        firstCalls += 1;
      },
    });
    const second = startWorker({
      pjcode: 'p',
      lockManager,
      serverChangeStream: stream,
      signalSource: secondSource,
      timer: secondTimer,
      runProjectSync: async () => {
        secondCalls += 1;
      },
    });
    await settle();
    expect(firstCalls).toBe(1);
    expect(secondCalls).toBe(0);
    first.stop();
    expect(stream.subscriberCount('p')).toBe(0);
    expect(firstSource.listenerCount()).toBe(0);
    expect(firstTimer.listenerCount()).toBe(0);
    await settle();
    expect(secondCalls).toBe(1);
    stream.emitPatch('p');
    await settle();
    expect(firstCalls).toBe(1);
    expect(secondCalls).toBe(2);
    second.stop();
  });
});
