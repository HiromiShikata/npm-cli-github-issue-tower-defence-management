import { createConsoleRequestPriorityGate } from './consoleRequestPriorityGate';

describe('console request priority gate with a slow foreground read', () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('keeps background requests blocked for as long as the foreground read is pending', async () => {
    const gate = createConsoleRequestPriorityGate({ backgroundLimit: 2 });
    let settle: (() => void) | undefined;
    const foreground = gate.runForeground(
      () =>
        new Promise<void>((resolve) => {
          settle = resolve;
        }),
    );

    await jest.advanceTimersByTimeAsync(10000);
    const blockedWhilePending = gate.tryStartBackground();

    settle?.();
    await foreground;
    const releasedAfterSettle = gate.tryStartBackground();

    expect({
      blockedWhilePending,
      startsAfterSettle: releasedAfterSettle !== null,
    }).toEqual({ blockedWhilePending: null, startsAfterSettle: true });
  });
});
