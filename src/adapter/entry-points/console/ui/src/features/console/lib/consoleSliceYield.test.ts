import { createSliceYield } from './consoleSliceYield';

describe('createSliceYield', () => {
  it('keeps a single exhausted caller pending until the yield finishes', async () => {
    let currentTime = 0;
    let resolveYield: (() => void) | undefined;
    let resolved = false;
    const yieldNow = jest.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveYield = resolve;
        }),
    );
    const yieldIfSliceExhausted = createSliceYield({
      budgetMs: 10,
      now: () => currentTime,
      yieldNow,
    });

    await yieldIfSliceExhausted();
    currentTime = 10;
    const pending = yieldIfSliceExhausted().then(() => {
      resolved = true;
    });

    await Promise.resolve();
    await Promise.resolve();
    expect(resolved).toBe(false);
    expect(yieldNow).toHaveBeenCalledTimes(1);

    resolveYield?.();
    await pending;
    expect(resolved).toBe(true);
  });

  it('keeps every exhausted caller pending until the yield finishes', async () => {
    let currentTime = 0;
    let resolveYield: (() => void) | undefined;
    let firstResolved = false;
    let secondResolved = false;
    const yieldNow = jest.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveYield = resolve;
        }),
    );
    const yieldIfSliceExhausted = createSliceYield({
      budgetMs: 10,
      now: () => currentTime,
      yieldNow,
    });

    await yieldIfSliceExhausted();
    currentTime = 10;
    const first = yieldIfSliceExhausted().then(() => {
      firstResolved = true;
    });
    const second = yieldIfSliceExhausted().then(() => {
      secondResolved = true;
    });

    await Promise.resolve();
    expect(firstResolved).toBe(false);
    expect(secondResolved).toBe(false);
    expect(yieldNow).toHaveBeenCalledTimes(1);

    resolveYield?.();
    await Promise.all([first, second]);
    expect(firstResolved).toBe(true);
    expect(secondResolved).toBe(true);
  });

  it('yields only after the budget and shares a pending yield with concurrent callers', async () => {
    let currentTime = 0;
    let resolveYield: (() => void) | undefined;
    const yieldNow = jest.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveYield = resolve;
        }),
    );
    const yieldIfSliceExhausted = createSliceYield({
      budgetMs: 10,
      now: () => currentTime,
      yieldNow,
    });

    await yieldIfSliceExhausted();
    currentTime = 9;
    await yieldIfSliceExhausted();
    expect(yieldNow).not.toHaveBeenCalled();

    currentTime = 10;
    const first = yieldIfSliceExhausted();
    const second = yieldIfSliceExhausted();
    expect(yieldNow).toHaveBeenCalledTimes(1);
    resolveYield?.();
    await Promise.all([first, second]);

    currentTime = 19;
    await yieldIfSliceExhausted();
    expect(yieldNow).toHaveBeenCalledTimes(1);
    currentTime = 20;
    const secondYield = yieldIfSliceExhausted();
    expect(yieldNow).toHaveBeenCalledTimes(2);
    resolveYield?.();
    await secondYield;
  });
});
