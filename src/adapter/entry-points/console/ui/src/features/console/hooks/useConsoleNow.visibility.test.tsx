import { act, renderHook } from '@testing-library/react';
import { useConsoleNow } from './useConsoleNow';

describe('useConsoleNow visibility', () => {
  const visibilityStateDescriptor = Object.getOwnPropertyDescriptor(
    document,
    'visibilityState',
  );

  afterEach(() => {
    jest.useRealTimers();
    if (visibilityStateDescriptor !== undefined) {
      Object.defineProperty(
        document,
        'visibilityState',
        visibilityStateDescriptor,
      );
    }
  });

  it('does not tick while the document is hidden', () => {
    jest.useFakeTimers({ now: 1000 });
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => 'hidden',
    });
    const setIntervalSpy = jest.spyOn(globalThis, 'setInterval');
    const rendered = renderHook(() => useConsoleNow());
    const initialNow = rendered.result.current;

    act(() => {
      jest.advanceTimersByTime(5000);
    });

    expect(setIntervalSpy).not.toHaveBeenCalled();
    expect(rendered.result.current).toBe(initialNow);
  });
});
