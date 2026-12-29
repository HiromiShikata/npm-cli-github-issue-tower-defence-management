import { createSliceYield } from './consoleSliceYield';

describe('createSliceYield', () => {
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
    await yieldIfSliceExhausted();
    expect(yieldNow).toHaveBeenCalledTimes(2);
  });
});
