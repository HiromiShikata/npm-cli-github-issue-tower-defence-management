import { act, renderHook } from '@testing-library/react';
import { useConsoleNow } from './useConsoleNow';

describe('useConsoleNow', () => {
  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('does not create an interval or change while disabled', () => {
    jest.useFakeTimers({ now: 1000 });
    const setIntervalSpy = jest.spyOn(globalThis, 'setInterval');
    const view = renderHook(() => useConsoleNow(false));
    const initialNow = view.result.current;

    act(() => {
      jest.advanceTimersByTime(5000);
    });

    expect(setIntervalSpy).not.toHaveBeenCalled();
    expect(view.result.current).toBe(initialNow);
  });

  it('updates once per second while enabled and clears its interval on unmount', () => {
    jest.useFakeTimers({ now: 1000 });
    const clearIntervalSpy = jest.spyOn(globalThis, 'clearInterval');
    let renderCount = 0;
    const view = renderHook(() => {
      renderCount += 1;
      return useConsoleNow(true);
    });

    act(() => {
      jest.advanceTimersByTime(5000);
    });
    view.unmount();

    expect(renderCount).toBeGreaterThanOrEqual(5);
    expect(clearIntervalSpy).toHaveBeenCalled();
  });
});
