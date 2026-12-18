import { yieldToMainThread } from './yieldToMainThread';

describe('yieldToMainThread', () => {
  const originalScheduler = globalThis.scheduler;

  afterEach(() => {
    jest.useRealTimers();
    Object.defineProperty(globalThis, 'scheduler', {
      configurable: true,
      value: originalScheduler,
    });
  });

  it('uses scheduler.yield when available', async () => {
    const schedulerYield = jest.fn().mockResolvedValue(undefined);
    Object.defineProperty(globalThis, 'scheduler', {
      configurable: true,
      value: { yield: schedulerYield },
    });

    await expect(yieldToMainThread()).resolves.toBeUndefined();
    expect(schedulerYield).toHaveBeenCalledTimes(1);
  });

  it('uses a zero-delay macrotask without scheduler', async () => {
    jest.useFakeTimers();
    Object.defineProperty(globalThis, 'scheduler', {
      configurable: true,
      value: undefined,
    });
    const setTimeoutSpy = jest.spyOn(globalThis, 'setTimeout');
    let resolved = false;

    const yielded = yieldToMainThread().then(() => {
      resolved = true;
    });

    expect(setTimeoutSpy).toHaveBeenCalledWith(expect.any(Function), 0);
    expect(resolved).toBe(false);
    await jest.advanceTimersByTimeAsync(0);
    await yielded;
    expect(resolved).toBe(true);
  });
});
