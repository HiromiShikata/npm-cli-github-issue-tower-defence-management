import { act, cleanup, render, screen } from '@testing-library/react';
import { ConsoleProjectTimerBar } from './ConsoleProjectTimerBar';

const START = new Date('2026-08-30T10:00:00.000Z');
const ENDS_AT = new Date(START.getTime() + 30 * 60 * 1000).toISOString();

describe('ConsoleProjectTimerBar live clock wiring', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(START);
  });

  afterEach(() => {
    cleanup();
    jest.useRealTimers();
  });

  it('renders nothing and creates no interval without a timer', () => {
    const setIntervalSpy = jest.spyOn(globalThis, 'setInterval');
    const callsBeforeRender = setIntervalSpy.mock.calls.length;
    const { container } = render(
      <ConsoleProjectTimerBar timerEndsAt={null} timerTotalSeconds={null} />,
    );

    expect(container).toBeEmptyDOMElement();
    expect(setIntervalSpy.mock.calls.length).toBe(callsBeforeRender);
    act(() => {
      jest.advanceTimersByTime(5000);
    });
    expect(setIntervalSpy.mock.calls.length).toBe(callsBeforeRender);
    setIntervalSpy.mockRestore();
  });

  it('updates remaining time every second when a timer exists', () => {
    render(
      <ConsoleProjectTimerBar
        timerEndsAt={ENDS_AT}
        timerTotalSeconds={1800}
      />,
    );
    expect(screen.getByText('30:00')).toBeInTheDocument();

    act(() => {
      jest.advanceTimersByTime(1000);
    });

    expect(screen.getByText('29:59')).toBeInTheDocument();
  });
});
