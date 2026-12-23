import {
  CONSOLE_BACKGROUND_REQUEST_LIMIT,
  CONSOLE_FOREGROUND_PRIORITY_MS,
  CONSOLE_IMAGE_BACKGROUND_REQUEST_LIMIT,
  CONSOLE_VISIBLE_BACKGROUND_REQUEST_LIMIT,
  createConsoleRequestPriorityGate,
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
    // Changed from 2 to 6 and the image lane 8 was added: the owner raised the
    // detail slots and image lanes. Detail and image lanes have separate limits.
    expect(CONSOLE_BACKGROUND_REQUEST_LIMIT).toBe(6);
    expect(CONSOLE_IMAGE_BACKGROUND_REQUEST_LIMIT).toBe(8);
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
