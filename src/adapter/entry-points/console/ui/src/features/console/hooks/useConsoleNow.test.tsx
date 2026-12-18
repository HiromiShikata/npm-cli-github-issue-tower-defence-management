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
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => 'visible',
    });
    const clearIntervalSpy = jest.spyOn(globalThis, 'clearInterval');
    const view = renderHook(() => useConsoleNow(true));

    act(() => {
      jest.advanceTimersByTime(5000);
    });
    const nowAfterFiveSeconds = view.result.current;
    view.unmount();

    expect(nowAfterFiveSeconds).toBe(6000);
    expect(clearIntervalSpy).toHaveBeenCalled();
  });
});
