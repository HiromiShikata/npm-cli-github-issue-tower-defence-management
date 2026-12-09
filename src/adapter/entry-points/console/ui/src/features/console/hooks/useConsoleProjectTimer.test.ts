import { renderHook } from '@testing-library/react';
import { useConsoleProjectTimer } from './useConsoleProjectTimer';

describe('useConsoleProjectTimer', () => {
  beforeEach(() => {
    window.sessionStorage.clear();
    jest.spyOn(Date, 'now');
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('returns false before the configured minutes have elapsed', () => {
    (Date.now as jest.Mock).mockReturnValue(1000);
    const { result } = renderHook(() => useConsoleProjectTimer('alpha', true));
    (Date.now as jest.Mock).mockReturnValue(1000 + 4 * 60 * 1000);
    expect(result.current.isTimerExpired(5)).toBe(false);
  });

  it('returns true once the configured minutes have elapsed', () => {
    (Date.now as jest.Mock).mockReturnValue(0);
    const { result } = renderHook(() => useConsoleProjectTimer('alpha', true));
    (Date.now as jest.Mock).mockReturnValue(5 * 60 * 1000);
    expect(result.current.isTimerExpired(5)).toBe(true);
  });

  it('returns true after more than the configured minutes have elapsed', () => {
    (Date.now as jest.Mock).mockReturnValue(0);
    const { result } = renderHook(() => useConsoleProjectTimer('alpha', true));
    (Date.now as jest.Mock).mockReturnValue(10 * 60 * 1000);
    expect(result.current.isTimerExpired(5)).toBe(true);
  });

  it('returns false when minutes is 0 regardless of elapsed time', () => {
    (Date.now as jest.Mock).mockReturnValue(0);
    const { result } = renderHook(() => useConsoleProjectTimer('alpha', true));
    (Date.now as jest.Mock).mockReturnValue(10 * 60 * 1000);
    expect(result.current.isTimerExpired(0)).toBe(false);
  });

  it('returns false when minutes is negative', () => {
    (Date.now as jest.Mock).mockReturnValue(0);
    const { result } = renderHook(() => useConsoleProjectTimer('alpha', true));
    (Date.now as jest.Mock).mockReturnValue(10 * 60 * 1000);
    expect(result.current.isTimerExpired(-1)).toBe(false);
  });

  it('returns the mount time as timerStartedAtMs', () => {
    (Date.now as jest.Mock).mockReturnValue(1_000);
    const { result } = renderHook(() => useConsoleProjectTimer('alpha', true));

    expect(result.current.timerStartedAtMs).toBe(1_000);
  });

  it('returns the new time as timerStartedAtMs after pjcode changes', () => {
    (Date.now as jest.Mock).mockReturnValue(1_000);
    const { result, rerender } = renderHook(
      ({ pjcode }: { pjcode: string | null }) =>
        useConsoleProjectTimer(pjcode, true),
      { initialProps: { pjcode: 'alpha' } },
    );
    (Date.now as jest.Mock).mockReturnValue(2_000);

    rerender({ pjcode: 'beta' });

    expect(result.current.timerStartedAtMs).toBe(2_000);
  });

  it('keeps timerStartedAtMs when pjcode stays the same', () => {
    (Date.now as jest.Mock).mockReturnValue(1_000);
    const { result, rerender } = renderHook(
      ({ pjcode }: { pjcode: string | null }) =>
        useConsoleProjectTimer(pjcode, true),
      { initialProps: { pjcode: 'alpha' } },
    );
    (Date.now as jest.Mock).mockReturnValue(2_000);

    rerender({ pjcode: 'alpha' });

    expect(result.current.timerStartedAtMs).toBe(1_000);
  });

  it('resets the start time when pjcode changes', () => {
    (Date.now as jest.Mock).mockReturnValue(0);
    const { result, rerender } = renderHook(
      ({ pjcode }: { pjcode: string | null }) =>
        useConsoleProjectTimer(pjcode, true),
      { initialProps: { pjcode: 'alpha' } },
    );
    (Date.now as jest.Mock).mockReturnValue(4 * 60 * 1000);
    rerender({ pjcode: 'beta' });
    (Date.now as jest.Mock).mockReturnValue(4 * 60 * 1000 + 30 * 1000);
    expect(result.current.isTimerExpired(5)).toBe(false);
  });

  it('keeps the original start time when the page is reloaded for the same pjcode', () => {
    (Date.now as jest.Mock).mockReturnValue(0);
    const first = renderHook(() => useConsoleProjectTimer('alpha', true));
    first.unmount();
    (Date.now as jest.Mock).mockReturnValue(4 * 60 * 1000);
    const { result } = renderHook(() => useConsoleProjectTimer('alpha', true));

    expect(result.current.timerStartedAtMs).toBe(0);
    expect(result.current.isTimerExpired(5)).toBe(false);
    (Date.now as jest.Mock).mockReturnValue(5 * 60 * 1000);
    expect(result.current.isTimerExpired(5)).toBe(true);
  });

  it('starts fresh for the new project when the pjcode differs after a reload', () => {
    (Date.now as jest.Mock).mockReturnValue(0);
    renderHook(() => useConsoleProjectTimer('alpha', true)).unmount();
    (Date.now as jest.Mock).mockReturnValue(4 * 60 * 1000);
    const { result } = renderHook(() => useConsoleProjectTimer('beta', true));

    expect(result.current.timerStartedAtMs).toBe(4 * 60 * 1000);
  });

  it('starts fresh when returning to a project after another project was started', () => {
    (Date.now as jest.Mock).mockReturnValue(0);
    renderHook(() => useConsoleProjectTimer('alpha', true)).unmount();
    (Date.now as jest.Mock).mockReturnValue(4 * 60 * 1000);
    renderHook(() => useConsoleProjectTimer('beta', true)).unmount();
    (Date.now as jest.Mock).mockReturnValue(6 * 60 * 1000);
    const { result } = renderHook(() => useConsoleProjectTimer('alpha', true));

    expect(result.current.timerStartedAtMs).toBe(6 * 60 * 1000);
  });

  it('keeps the start time when pjcode becomes null and returns to the same project', () => {
    (Date.now as jest.Mock).mockReturnValue(0);
    const { result, rerender } = renderHook(
      ({ pjcode }: { pjcode: string | null }) =>
        useConsoleProjectTimer(pjcode, true),
      { initialProps: { pjcode: 'alpha' as string | null } },
    );
    (Date.now as jest.Mock).mockReturnValue(60 * 1000);
    rerender({ pjcode: null });
    (Date.now as jest.Mock).mockReturnValue(2 * 60 * 1000);
    rerender({ pjcode: 'alpha' });

    expect(result.current.timerStartedAtMs).toBe(0);
  });
});

describe('useConsoleProjectTimer storage failures', () => {
  it('still starts when sessionStorage access is denied', () => {
    jest.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('storage denied');
    });
    jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('storage denied');
    });
    expect(() =>
      renderHook(() => useConsoleProjectTimer('project', true)),
    ).not.toThrow();
  });
});

describe('useConsoleProjectTimer when timer mode turns on', () => {
  beforeEach(() => {
    window.sessionStorage.clear();
    jest.spyOn(Date, 'now');
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  type Props = { pjcode: string | null; timerMode: boolean };

  it('restarts the timer of the displayed project at the moment timer mode turns on', () => {
    (Date.now as jest.Mock).mockReturnValue(0);
    const { result, rerender } = renderHook(
      ({ pjcode, timerMode }: Props) =>
        useConsoleProjectTimer(pjcode, timerMode),
      { initialProps: { pjcode: 'alpha', timerMode: false } as Props },
    );
    (Date.now as jest.Mock).mockReturnValue(20 * 60 * 1000);
    rerender({ pjcode: 'alpha', timerMode: true });

    expect(result.current.timerStartedAtMs).toBe(20 * 60 * 1000);
    expect(result.current.isTimerExpired(5)).toBe(false);
    (Date.now as jest.Mock).mockReturnValue(25 * 60 * 1000);
    expect(result.current.isTimerExpired(5)).toBe(true);
  });

  it('does not restart the timer when timer mode stays on', () => {
    (Date.now as jest.Mock).mockReturnValue(1_000);
    const { result, rerender } = renderHook(
      ({ pjcode, timerMode }: Props) =>
        useConsoleProjectTimer(pjcode, timerMode),
      { initialProps: { pjcode: 'alpha', timerMode: true } as Props },
    );
    (Date.now as jest.Mock).mockReturnValue(2_000);
    rerender({ pjcode: 'alpha', timerMode: true });

    expect(result.current.timerStartedAtMs).toBe(1_000);
  });

  it('does not restart the timer when timer mode turns off', () => {
    (Date.now as jest.Mock).mockReturnValue(1_000);
    const { result, rerender } = renderHook(
      ({ pjcode, timerMode }: Props) =>
        useConsoleProjectTimer(pjcode, timerMode),
      { initialProps: { pjcode: 'alpha', timerMode: true } as Props },
    );
    (Date.now as jest.Mock).mockReturnValue(2_000);
    rerender({ pjcode: 'alpha', timerMode: false });

    expect(result.current.timerStartedAtMs).toBe(1_000);
  });
});
