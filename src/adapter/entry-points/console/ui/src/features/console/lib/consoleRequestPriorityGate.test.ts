import {
  CONSOLE_BACKGROUND_REQUEST_LIMIT,
  CONSOLE_FOREGROUND_PRIORITY_MS,
  CONSOLE_VISIBLE_BACKGROUND_REQUEST_LIMIT,
  createConsoleRequestPriorityGate,
  runWhenConsoleForegroundIdle,
  waitForConsoleForegroundIdle,
} from './consoleRequestPriorityGate';

describe('createConsoleRequestPriorityGate', () => {
  it.each([
    { backgroundLimit: 0, expected: 0 },
    { backgroundLimit: 1, expected: 1 },
    { backgroundLimit: 2, expected: 2 },
  ])(
    'enforces the configured background limit',
    ({ backgroundLimit, expected }) => {
      const gate = createConsoleRequestPriorityGate({ backgroundLimit });
      const releases = Array.from({ length: expected + 1 }, () =>
        gate.tryStartBackground(),
      );
      expect(releases.filter((release) => release !== null)).toHaveLength(
        expected,
      );
      releases.forEach((release) => {
        release?.();
      });
    },
  );

  it('uses the shared limit constant', () => {
    expect(CONSOLE_BACKGROUND_REQUEST_LIMIT).toBe(2);
  });

  it('uses the visible background limit default', () => {
    expect(CONSOLE_VISIBLE_BACKGROUND_REQUEST_LIMIT).toBe(6);
    const gate = createConsoleRequestPriorityGate({ backgroundLimit: 2 });
    const releases = Array.from({ length: 7 }, () =>
      gate.tryStartBackground('visible'),
    );
    expect(releases.filter((release) => release !== null)).toHaveLength(6);
    releases.forEach((release) => {
      release?.();
    });
  });

  it('keeps visible slots independent of speculative slots', () => {
    const gate = createConsoleRequestPriorityGate({
      backgroundLimit: 2,
      visibleBackgroundLimit: 2,
    });
    const speculativeReleases = [
      gate.tryStartBackground(),
      gate.tryStartBackground(),
    ];
    expect(gate.tryStartBackground('visible')).not.toBeNull();
    speculativeReleases.forEach((release) => {
      release?.();
    });
  });

  it('refuses speculative work while any visible slot is taken', () => {
    const gate = createConsoleRequestPriorityGate({
      backgroundLimit: 2,
      visibleBackgroundLimit: 2,
    });
    const visibleRelease = gate.tryStartBackground('visible');
    expect(gate.tryStartBackground()).toBeNull();
    visibleRelease?.();
    expect(gate.tryStartBackground()).not.toBeNull();
  });

  it('refuses speculative work while a visible listener is registered', () => {
    const gate = createConsoleRequestPriorityGate({ backgroundLimit: 1 });
    const unsubscribeVisible = gate.onBackgroundMayStart(jest.fn(), 'visible');

    expect(gate.tryStartBackground()).toBeNull();
    unsubscribeVisible();
    const release = gate.tryStartBackground();
    expect(release).not.toBeNull();
    release?.();
  });

  it('notifies speculative listeners when the last visible listener unsubscribes', () => {
    const gate = createConsoleRequestPriorityGate({ backgroundLimit: 1 });
    const speculativeListener = jest.fn();
    const unsubscribeVisible = gate.onBackgroundMayStart(jest.fn(), 'visible');
    gate.onBackgroundMayStart(speculativeListener);

    unsubscribeVisible();

    expect(speculativeListener).toHaveBeenCalledTimes(1);
  });

  it('notifies visible listeners before speculative listeners after release', () => {
    const gate = createConsoleRequestPriorityGate({
      backgroundLimit: 1,
      visibleBackgroundLimit: 1,
    });
    const notifications: string[] = [];
    gate.onBackgroundMayStart(() => notifications.push('speculative'));
    gate.onBackgroundMayStart(() => notifications.push('visible'), 'visible');
    const release = gate.tryStartBackground('visible');
    release?.();
    expect(notifications).toEqual(['visible', 'speculative']);
  });

  it('shares freed speculative slots in turn between two waiting listeners', () => {
    const gate = createConsoleRequestPriorityGate({ backgroundLimit: 1 });
    const grants: string[] = [];
    const heldReleases: Array<() => void> = [];
    const claimFor = (name: string) => () => {
      const release = gate.tryStartBackground();
      if (release !== null) {
        grants.push(name);
        heldReleases.push(release);
      }
    };
    gate.onBackgroundMayStart(claimFor('first'));
    gate.onBackgroundMayStart(claimFor('second'));
    claimFor('first')();
    for (let round = 0; round < 4; round += 1) {
      heldReleases.shift()?.();
    }
    expect(grants).toEqual(['first', 'first', 'second', 'first', 'second']);
  });

  it('blocks background work while foreground work is pending and resumes after it settles', async () => {
    const gate = createConsoleRequestPriorityGate({ backgroundLimit: 2 });
    let resolveTask!: () => void;
    const task = gate.runForeground(
      () =>
        new Promise<void>((resolve) => {
          resolveTask = resolve;
        }),
    );
    expect(gate.tryStartBackground()).toBeNull();
    resolveTask();
    await task;
    expect(gate.tryStartBackground()).not.toBeNull();
  });

  it('releases a background slot only once', () => {
    const gate = createConsoleRequestPriorityGate({ backgroundLimit: 1 });
    const release = gate.tryStartBackground();
    expect(release).not.toBeNull();
    release?.();
    release?.();
    expect(gate.tryStartBackground()).not.toBeNull();
    expect(gate.tryStartBackground()).toBeNull();
  });

  it('notifies listeners on foreground and background transitions', async () => {
    const gate = createConsoleRequestPriorityGate({ backgroundLimit: 1 });
    const foregroundStart = jest.fn();
    const backgroundMayStart = jest.fn();
    gate.onForegroundStart(foregroundStart);
    gate.onBackgroundMayStart(backgroundMayStart);
    let resolveTask!: () => void;
    const task = gate.runForeground(
      () =>
        new Promise<void>((resolve) => {
          resolveTask = resolve;
        }),
    );
    expect(foregroundStart).toHaveBeenCalledTimes(1);
    expect(backgroundMayStart).not.toHaveBeenCalled();
    resolveTask();
    await task;
    expect(backgroundMayStart).toHaveBeenCalledTimes(1);
    const release = gate.tryStartBackground();
    release?.();
    expect(backgroundMayStart).toHaveBeenCalledTimes(2);
  });

  it('supports unsubscribe functions', async () => {
    const gate = createConsoleRequestPriorityGate({ backgroundLimit: 1 });
    const foregroundStart = jest.fn();
    const backgroundMayStart = jest.fn();
    const unsubscribeForeground = gate.onForegroundStart(foregroundStart);
    const unsubscribeBackground = gate.onBackgroundMayStart(backgroundMayStart);
    unsubscribeForeground();
    unsubscribeBackground();
    await gate.runForeground(async () => undefined);
    const release = gate.tryStartBackground();
    release?.();
    expect(foregroundStart).not.toHaveBeenCalled();
    expect(backgroundMayStart).not.toHaveBeenCalled();
  });

  it('propagates rejection and decrements the foreground count', async () => {
    const gate = createConsoleRequestPriorityGate({ backgroundLimit: 1 });
    const error = new Error('foreground failed');
    await expect(
      gate.runForeground(async () => {
        throw error;
      }),
    ).rejects.toBe(error);
    expect(gate.tryStartBackground()).not.toBeNull();
  });

  it('runs a foreground-idle task synchronously when no foreground work is pending', () => {
    const gate = createConsoleRequestPriorityGate({ backgroundLimit: 1 });
    const task = jest.fn();

    runWhenConsoleForegroundIdle(task, gate);

    expect(task).toHaveBeenCalledTimes(1);
  });

  it('runs a foreground-idle task once after foreground media is released', () => {
    const gate = createConsoleRequestPriorityGate({ backgroundLimit: 1 });
    const task = jest.fn();
    const releaseMedia = gate.beginForegroundMedia();

    runWhenConsoleForegroundIdle(task, gate);
    expect(task).not.toHaveBeenCalled();

    releaseMedia();

    expect(task).toHaveBeenCalledTimes(1);
    releaseMedia();
    expect(task).toHaveBeenCalledTimes(1);
  });

  it('cancels a foreground-idle task before foreground media is released', () => {
    const gate = createConsoleRequestPriorityGate({ backgroundLimit: 1 });
    const task = jest.fn();
    const releaseMedia = gate.beginForegroundMedia();
    const cancel = runWhenConsoleForegroundIdle(task, gate);

    cancel();
    releaseMedia();

    expect(task).not.toHaveBeenCalled();
  });

  it('waits for foreground media to be released before resolving', async () => {
    const gate = createConsoleRequestPriorityGate({ backgroundLimit: 1 });
    const releaseMedia = gate.beginForegroundMedia();
    let resolved = false;
    const idle = waitForConsoleForegroundIdle(gate).then(() => {
      resolved = true;
    });

    await Promise.resolve();
    expect(resolved).toBe(false);

    releaseMedia();
    await idle;
    expect(resolved).toBe(true);
  });
});

describe('foreground priority window', () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('blocks background work only until the foreground priority window expires', async () => {
    const gate = createConsoleRequestPriorityGate({ backgroundLimit: 1 });
    const backgroundMayStart = jest.fn();
    gate.onBackgroundMayStart(backgroundMayStart);
    let resolveTask!: () => void;
    const task = gate.runForeground(
      () =>
        new Promise<void>((resolve) => {
          resolveTask = resolve;
        }),
    );

    expect(gate.tryStartBackground()).toBeNull();
    jest.advanceTimersByTime(CONSOLE_FOREGROUND_PRIORITY_MS - 1);
    expect(gate.tryStartBackground()).toBeNull();

    jest.advanceTimersByTime(1);
    expect(backgroundMayStart).toHaveBeenCalledTimes(1);
    const release = gate.tryStartBackground();
    expect(release).not.toBeNull();
    release?.();
    resolveTask();
    await task;
  });

  it.each([
    {
      label: 'resolves with its value',
      settle: (
        resolve: (value: string) => void,
        _reject: (error: Error) => void,
      ) => resolve('result'),
      assert: (task: Promise<string>) => expect(task).resolves.toBe('result'),
    },
    {
      label: 'rejects with its error',
      settle: (
        _resolve: (value: string) => void,
        reject: (error: Error) => void,
      ) => reject(new Error('foreground failed after expiry')),
      assert: (task: Promise<string>) =>
        expect(task).rejects.toThrow('foreground failed after expiry'),
    },
  ])(
    'leaves the foreground task unchanged when it $label',
    async ({ settle, assert }) => {
      const gate = createConsoleRequestPriorityGate({ backgroundLimit: 1 });
      let resolveTask!: (value: string) => void;
      let rejectTask!: (error: Error) => void;
      const task = gate.runForeground(
        () =>
          new Promise<string>((resolve, reject) => {
            resolveTask = resolve;
            rejectTask = reject;
          }),
      );

      jest.advanceTimersByTime(CONSOLE_FOREGROUND_PRIORITY_MS);
      settle(resolveTask, rejectTask);
      await assert(task);
    },
  );

  it('does not decrement the blocking count when a foreground task settles after expiry', async () => {
    const gate = createConsoleRequestPriorityGate({ backgroundLimit: 1 });
    let resolveFirstTask!: () => void;
    const firstTask = gate.runForeground(
      () =>
        new Promise<void>((resolve) => {
          resolveFirstTask = resolve;
        }),
    );
    jest.advanceTimersByTime(CONSOLE_FOREGROUND_PRIORITY_MS);
    resolveFirstTask();
    await firstTask;

    let resolveSecondTask!: () => void;
    const secondTask = gate.runForeground(
      () =>
        new Promise<void>((resolve) => {
          resolveSecondTask = resolve;
        }),
    );
    expect(gate.tryStartBackground()).toBeNull();
    resolveSecondTask();
    await secondTask;
  });

  it('clears the foreground timer when the task settles before expiry', async () => {
    const gate = createConsoleRequestPriorityGate({ backgroundLimit: 1 });
    const task = gate.runForeground(async () => 'result');

    await expect(task).resolves.toBe('result');
    expect(jest.getTimerCount()).toBe(0);
  });

  it('uses the default foreground priority window', async () => {
    expect(CONSOLE_FOREGROUND_PRIORITY_MS).toBe(2000);
    const gate = createConsoleRequestPriorityGate({ backgroundLimit: 1 });
    let resolveTask!: () => void;
    const task = gate.runForeground(
      () =>
        new Promise<void>((resolve) => {
          resolveTask = resolve;
        }),
    );

    jest.advanceTimersByTime(CONSOLE_FOREGROUND_PRIORITY_MS - 1);
    expect(gate.tryStartBackground()).toBeNull();
    jest.advanceTimersByTime(1);
    const release = gate.tryStartBackground();
    expect(release).not.toBeNull();
    release?.();
    resolveTask();
    await task;
  });
});

describe('foreground write priority window', () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it.each([
    {
      label: 'resolves with its value',
      settle: (resolve: (value: string) => void) => resolve('result'),
      assert: (task: Promise<string>) => expect(task).resolves.toBe('result'),
    },
    {
      label: 'rejects with its error',
      settle: (
        _resolve: (value: string) => void,
        reject: (error: Error) => void,
      ) => reject(new Error('write failed')),
      assert: (task: Promise<string>) =>
        expect(task).rejects.toThrow('write failed'),
    },
  ])(
    'returns and settles the write task when it $label',
    async ({ settle, assert }) => {
      let resolveTask!: (value: string) => void;
      let rejectTask!: (error: Error) => void;
      const task = createConsoleRequestPriorityGate({
        backgroundLimit: 1,
      }).runForegroundWrite(
        () =>
          new Promise<string>((resolve, reject) => {
            resolveTask = resolve;
            rejectTask = reject;
          }),
      );

      settle(resolveTask, rejectTask);
      await assert(task);
    },
  );

  it('starts write priority without blocking visible work', async () => {
    const gate = createConsoleRequestPriorityGate({
      backgroundLimit: 1,
      imageBackgroundLimit: 1,
    });
    const foregroundStart = jest.fn();
    const backgroundMayStart = jest.fn();
    gate.onForegroundStart(foregroundStart);
    gate.onBackgroundMayStart(backgroundMayStart);
    let finishWrite!: () => void;
    const write = gate.runForegroundWrite(
      () =>
        new Promise<void>((resolve) => {
          finishWrite = resolve;
        }),
    );

    expect(foregroundStart).toHaveBeenCalledTimes(1);
    expect(gate.tryStartBackground('speculative', 'detail')).toBeNull();
    expect(gate.tryStartBackground('speculative', 'image')).toBeNull();
    expect(gate.tryStartBackground('visible')).not.toBeNull();
    expect(gate.isForegroundPending()).toBe(false);

    finishWrite();
    await write;
    expect(backgroundMayStart).toHaveBeenCalledTimes(1);
    const release = gate.tryStartBackground('speculative', 'detail');
    expect(release).not.toBeNull();
    release?.();
  });

  it('releases speculative work after the write priority window expires', async () => {
    const gate = createConsoleRequestPriorityGate({ backgroundLimit: 1 });
    const backgroundMayStart = jest.fn();
    gate.onBackgroundMayStart(backgroundMayStart);
    let finishWrite!: () => void;
    const write = gate.runForegroundWrite(
      () =>
        new Promise<void>((resolve) => {
          finishWrite = resolve;
        }),
    );

    jest.advanceTimersByTime(CONSOLE_FOREGROUND_PRIORITY_MS - 1);
    expect(gate.tryStartBackground('speculative', 'detail')).toBeNull();
    jest.advanceTimersByTime(1);

    expect(backgroundMayStart).toHaveBeenCalledTimes(1);
    const release = gate.tryStartBackground('speculative', 'detail');
    expect(release).not.toBeNull();
    release?.();
    finishWrite();
    await write;
  });

  it('keeps speculative work blocked until the last write settles', async () => {
    const gate = createConsoleRequestPriorityGate({ backgroundLimit: 1 });
    let finishFirstWrite!: () => void;
    let finishSecondWrite!: () => void;
    const firstWrite = gate.runForegroundWrite(
      () =>
        new Promise<void>((resolve) => {
          finishFirstWrite = resolve;
        }),
    );
    const secondWrite = gate.runForegroundWrite(
      () =>
        new Promise<void>((resolve) => {
          finishSecondWrite = resolve;
        }),
    );

    finishFirstWrite();
    await firstWrite;
    expect(gate.tryStartBackground('speculative', 'detail')).toBeNull();
    finishSecondWrite();
    await secondWrite;
    const release = gate.tryStartBackground('speculative', 'detail');
    expect(release).not.toBeNull();
    release?.();
  });

  it('reports pending writes and notifies write listeners at every write start', async () => {
    const gate = createConsoleRequestPriorityGate({ backgroundLimit: 1 });
    const starts = jest.fn();
    const events: string[] = [];
    gate.onWriteStart(() => events.push('start'));
    const unsubscribe = gate.onWriteStart(starts);
    const releaseMedia = gate.beginForegroundMedia();
    let finishWrite!: () => void;
    const write = gate.runForegroundWrite(
      () =>
        new Promise<void>((resolve) => {
          events.push('task');
          finishWrite = resolve;
        }),
    );

    expect(events).toEqual(['start', 'task']);
    expect(starts).toHaveBeenCalledTimes(1);
    expect(gate.isWritePending()).toBe(true);
    const secondWrite = gate.runForegroundWrite(async () => undefined);
    expect(starts).toHaveBeenCalledTimes(2);
    await secondWrite;
    expect(gate.isWritePending()).toBe(true);

    unsubscribe();
    finishWrite();
    await write;
    releaseMedia();
    expect(gate.isWritePending()).toBe(false);
  });

  it('notifies write-idle listeners when the last write settles or expires', async () => {
    jest.useFakeTimers();
    try {
      const gate = createConsoleRequestPriorityGate({
        backgroundLimit: 1,
        foregroundPriorityMs: 10,
      });
      const idle = jest.fn();
      gate.onWriteIdle(idle);
      let finishWrite!: () => void;
      const write = gate.runForegroundWrite(
        () =>
          new Promise<void>((resolve) => {
            finishWrite = resolve;
          }),
      );
      jest.advanceTimersByTime(10);
      expect(idle).toHaveBeenCalledTimes(1);
      expect(gate.isWritePending()).toBe(false);
      finishWrite();
      await write;
      expect(idle).toHaveBeenCalledTimes(1);

      let finishSecondWrite!: () => void;
      const secondWrite = gate.runForegroundWrite(
        () =>
          new Promise<void>((resolve) => {
            finishSecondWrite = resolve;
          }),
      );
      finishSecondWrite();
      await secondWrite;
      expect(idle).toHaveBeenCalledTimes(2);
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('console request priority gate lane limits', () => {
  describe('image lane limit', () => {
    it.each([
      { imageBackgroundLimit: 1 },
      { imageBackgroundLimit: 2 },
      { imageBackgroundLimit: 3 },
    ])(
      'admits at most imageBackgroundLimit=$imageBackgroundLimit image background requests and still admits a detail request',
      ({ imageBackgroundLimit }) => {
        const gate = createConsoleRequestPriorityGate({
          backgroundLimit: 6,
          imageBackgroundLimit,
        });
        const imageReleases = Array.from(
          { length: imageBackgroundLimit + 1 },
          () => gate.tryStartBackground('speculative', 'image'),
        );
        expect(
          imageReleases.filter((release) => release !== null),
        ).toHaveLength(imageBackgroundLimit);
        const detailRelease = gate.tryStartBackground('speculative', 'detail');
        expect(detailRelease).not.toBeNull();
        [...imageReleases, detailRelease].forEach((release) => {
          release?.();
        });
      },
    );
  });

  describe('shared limit without imageBackgroundLimit', () => {
    const cases: Array<{
      backgroundLimit: number;
      held: Array<'detail' | 'image'>;
      next: 'detail' | 'image';
      releaseIndex: number;
    }> = [
      {
        backgroundLimit: 2,
        held: ['detail', 'image'],
        next: 'detail',
        releaseIndex: 0,
      },
      {
        backgroundLimit: 2,
        held: ['detail', 'image'],
        next: 'image',
        releaseIndex: 1,
      },
      {
        backgroundLimit: 3,
        held: ['image', 'image', 'detail'],
        next: 'detail',
        releaseIndex: 0,
      },
      {
        backgroundLimit: 3,
        held: ['image', 'image', 'detail'],
        next: 'image',
        releaseIndex: 2,
      },
      {
        backgroundLimit: 2,
        held: ['image', 'image'],
        next: 'detail',
        releaseIndex: 1,
      },
    ];

    it.each(cases)(
      'refuses a $next speculative request at backgroundLimit=$backgroundLimit and admits one after release $releaseIndex',
      ({ backgroundLimit, held, next, releaseIndex }) => {
        const gate = createConsoleRequestPriorityGate({ backgroundLimit });
        const releases = held.map((lane) =>
          gate.tryStartBackground('speculative', lane),
        );
        expect(releases).not.toContain(null);
        expect(gate.tryStartBackground('speculative', next)).toBeNull();
        releases[releaseIndex]?.();
        const admitted = gate.tryStartBackground('speculative', next);
        expect(admitted).not.toBeNull();
        expect(gate.tryStartBackground('speculative', next)).toBeNull();
        releases.forEach((release, index) => {
          if (index !== releaseIndex) release?.();
        });
        admitted?.();
      },
    );
  });

  describe('visible priority', () => {
    it.each([
      { visibleBackgroundLimit: 1, visibleLane: 'detail' as const },
      { visibleBackgroundLimit: 2, visibleLane: 'image' as const },
      { visibleBackgroundLimit: 3, visibleLane: 'detail' as const },
    ])(
      'admits visibleBackgroundLimit=$visibleBackgroundLimit visible requests while both speculative lanes are full',
      ({ visibleBackgroundLimit, visibleLane }) => {
        const gate = createConsoleRequestPriorityGate({
          backgroundLimit: 1,
          imageBackgroundLimit: 1,
          visibleBackgroundLimit,
        });
        const speculativeReleases = [
          gate.tryStartBackground('speculative', 'detail'),
          gate.tryStartBackground('speculative', 'image'),
        ];
        expect(speculativeReleases).not.toContain(null);
        expect(gate.tryStartBackground('speculative', 'detail')).toBeNull();
        expect(gate.tryStartBackground('speculative', 'image')).toBeNull();
        const visibleReleases = Array.from(
          { length: visibleBackgroundLimit + 1 },
          () => gate.tryStartBackground('visible', visibleLane),
        );
        expect(
          visibleReleases.filter((release) => release !== null),
        ).toHaveLength(visibleBackgroundLimit);
        [...speculativeReleases, ...visibleReleases].forEach((release) => {
          release?.();
        });
      },
    );
  });

  describe('foreground pending', () => {
    it.each([{ lane: 'detail' as const }, { lane: 'image' as const }])(
      'refuses speculative $lane work while a foreground task is pending and admits it once the task settles',
      async ({ lane }) => {
        const gate = createConsoleRequestPriorityGate({
          backgroundLimit: 2,
          imageBackgroundLimit: 2,
        });
        let finishForeground: () => void = () => undefined;
        const foreground = gate.runForeground(
          () =>
            new Promise<void>((resolve) => {
              finishForeground = resolve;
            }),
        );
        expect(gate.tryStartBackground('speculative', lane)).toBeNull();
        finishForeground();
        await foreground;
        const release = gate.tryStartBackground('speculative', lane);
        expect(release).not.toBeNull();
        release?.();
      },
    );
  });
});
