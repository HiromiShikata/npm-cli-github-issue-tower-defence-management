import { startAgentCommentWakeLoop } from './agentCommentWakeLoop';

const INTERVAL_MS = 1000;

beforeEach(() => {
  jest.useFakeTimers();
});

afterEach(() => {
  jest.useRealTimers();
});

describe('startAgentCommentWakeLoop', () => {
  test('runs immediately and then once per interval', async () => {
    const run = jest.fn(async () => undefined);
    const stop = startAgentCommentWakeLoop({
      run,
      intervalMilliseconds: INTERVAL_MS,
      logError: () => undefined,
    });

    await Promise.resolve();
    expect(run).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(3 * INTERVAL_MS);
    expect(run).toHaveBeenCalledTimes(4);

    await stop();
  });

  test('runs once per interval and stops when the stop function is awaited', async () => {
    const run = jest.fn(async () => undefined);
    const stop = startAgentCommentWakeLoop({
      run,
      intervalMilliseconds: INTERVAL_MS,
      logError: () => undefined,
    });

    await jest.advanceTimersByTimeAsync(3 * INTERVAL_MS);
    expect(run).toHaveBeenCalledTimes(4);

    await stop();
    await jest.advanceTimersByTimeAsync(5 * INTERVAL_MS);
    expect(run).toHaveBeenCalledTimes(4);
  });

  test('does not start a run while the previous one is still in flight', async () => {
    let finishRun: () => void = () => undefined;
    const run = jest.fn(
      () =>
        new Promise<void>((resolve) => {
          finishRun = resolve;
        }),
    );
    const stop = startAgentCommentWakeLoop({
      run,
      intervalMilliseconds: INTERVAL_MS,
      logError: () => undefined,
    });

    await jest.advanceTimersByTimeAsync(3 * INTERVAL_MS);
    expect(run).toHaveBeenCalledTimes(1);

    finishRun();
    await jest.advanceTimersByTimeAsync(INTERVAL_MS);
    expect(run).toHaveBeenCalledTimes(2);

    finishRun();
    await stop();
  });

  test('logs a failed run and keeps running', async () => {
    const run = jest.fn(async (): Promise<void> => undefined);
    run.mockRejectedValueOnce(new Error('listing failed'));
    const logError = jest.fn();
    const stop = startAgentCommentWakeLoop({
      run,
      intervalMilliseconds: INTERVAL_MS,
      logError,
    });

    await jest.advanceTimersByTimeAsync(2 * INTERVAL_MS);
    expect(logError).toHaveBeenCalledWith(
      'agent comment wake check failed: listing failed',
    );
    expect(run).toHaveBeenCalledTimes(3);

    await stop();
  });

  test('the stop function waits for a run already in flight', async () => {
    let finishRun: () => void = () => undefined;
    const run = jest.fn(
      () =>
        new Promise<void>((resolve) => {
          finishRun = resolve;
        }),
    );
    const stop = startAgentCommentWakeLoop({
      run,
      intervalMilliseconds: INTERVAL_MS,
      logError: () => undefined,
    });
    await jest.advanceTimersByTimeAsync(INTERVAL_MS);

    let stopped = false;
    const stopping = stop().then(() => {
      stopped = true;
    });
    await Promise.resolve();
    expect(stopped).toBe(false);

    finishRun();
    await stopping;
    expect(stopped).toBe(true);
  });
});
