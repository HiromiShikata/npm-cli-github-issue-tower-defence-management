import { act } from '@testing-library/react';
import { startLoadWithNetworkRetry } from './networkRetryingLoad';

type Reading = { value: string; isUnconfirmed: boolean };

const flushAsync = async (milliseconds: number): Promise<void> => {
  await act(async () => {
    await jest.advanceTimersByTimeAsync(milliseconds);
  });
};

describe('startLoadWithNetworkRetry with an unconfirmed value', () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
    Reflect.deleteProperty(document, 'visibilityState');
  });

  const start = (readings: Reading[]) => {
    let index = 0;
    const load = jest.fn(async (): Promise<Reading> => {
      const reading = readings[Math.min(index, readings.length - 1)];
      index += 1;
      return reading;
    });
    const onSuccess = jest.fn();
    const onFailure = jest.fn();
    const loader = startLoadWithNetworkRetry<Reading>({
      load,
      onSuccess,
      onFailure,
      isUnconfirmedValue: (reading) => reading.isUnconfirmed,
    });
    return { load, onSuccess, onFailure, loader };
  };

  it('passes every unconfirmed value to onSuccess and keeps the doubling backoff capped at 30 seconds', async () => {
    const saved: Reading = { value: 'saved', isUnconfirmed: true };
    const { load, onSuccess, loader } = start([saved]);
    await flushAsync(0);
    expect(load).toHaveBeenCalledTimes(1);
    expect(onSuccess).toHaveBeenCalledWith(saved);

    const delays = [1000, 2000, 4000, 8000, 16000, 30000, 30000];
    let expectedCalls = 1;
    for (const delay of delays) {
      await flushAsync(delay - 1);
      expect(load).toHaveBeenCalledTimes(expectedCalls);
      await flushAsync(1);
      expectedCalls += 1;
      expect(load).toHaveBeenCalledTimes(expectedCalls);
    }
    loader.stop();
  });

  it('stops retrying after a confirmed value and reports it to onSuccess', async () => {
    const confirmed: Reading = { value: 'server', isUnconfirmed: false };
    const { load, onSuccess, loader } = start([
      { value: 'saved', isUnconfirmed: true },
      confirmed,
    ]);
    await flushAsync(1000);
    expect(load).toHaveBeenCalledTimes(2);
    expect(onSuccess).toHaveBeenLastCalledWith(confirmed);
    await flushAsync(120000);
    expect(load).toHaveBeenCalledTimes(2);
    loader.stop();
  });

  it('reloads when the window comes online while the value is unconfirmed', async () => {
    const { load, loader } = start([
      { value: 'saved', isUnconfirmed: true },
      { value: 'server', isUnconfirmed: false },
    ]);
    await flushAsync(0);
    await act(async () => {
      window.dispatchEvent(new Event('online'));
      await jest.advanceTimersByTimeAsync(0);
    });
    expect(load).toHaveBeenCalledTimes(2);
    loader.stop();
  });

  it('reloads when the tab becomes visible while the value is unconfirmed', async () => {
    const { load, loader } = start([
      { value: 'saved', isUnconfirmed: true },
      { value: 'server', isUnconfirmed: false },
    ]);
    await flushAsync(0);
    Object.defineProperty(document, 'visibilityState', {
      value: 'visible',
      configurable: true,
    });
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
      await jest.advanceTimersByTimeAsync(0);
    });
    expect(load).toHaveBeenCalledTimes(2);
    loader.stop();
  });

  it('does not reload on online after the value was confirmed', async () => {
    const { load, loader } = start([{ value: 'server', isUnconfirmed: false }]);
    await flushAsync(0);
    await act(async () => {
      window.dispatchEvent(new Event('online'));
      await jest.advanceTimersByTimeAsync(0);
    });
    expect(load).toHaveBeenCalledTimes(1);
    loader.stop();
  });
});
