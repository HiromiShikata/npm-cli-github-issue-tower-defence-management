import { createConsoleRequestPriorityGate } from './consoleRequestPriorityGate';

describe('console request priority gate foreground media holds', () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('blocks speculative image work while a visible detail media hold is active', () => {
    const gate = createConsoleRequestPriorityGate({ backgroundLimit: 1 });

    const endMediaHold = gate.beginForegroundMedia();

    expect(gate.isForegroundPending()).toBe(true);
    expect(gate.tryStartBackground('speculative', 'image')).toBeNull();

    endMediaHold();
  });

  it('releases a media hold only once when its end function is called repeatedly', () => {
    const gate = createConsoleRequestPriorityGate({ backgroundLimit: 1 });
    const endMediaHold = gate.beginForegroundMedia();

    endMediaHold();
    endMediaHold();

    expect(gate.isForegroundPending()).toBe(false);
    expect(gate.tryStartBackground('speculative', 'image')).not.toBeNull();
  });

  it('keeps background work blocked until the last media hold ends', () => {
    const gate = createConsoleRequestPriorityGate({ backgroundLimit: 1 });
    const backgroundMayStart = jest.fn();
    gate.onBackgroundMayStart(backgroundMayStart);
    const endFirstMediaHold = gate.beginForegroundMedia();
    const endSecondMediaHold = gate.beginForegroundMedia();

    endFirstMediaHold();

    expect(gate.isForegroundPending()).toBe(true);
    expect(gate.tryStartBackground('speculative', 'image')).toBeNull();
    expect(backgroundMayStart).not.toHaveBeenCalled();

    endSecondMediaHold();

    expect(gate.isForegroundPending()).toBe(false);
    expect(backgroundMayStart).toHaveBeenCalledTimes(1);
    expect(gate.tryStartBackground('speculative', 'image')).not.toBeNull();
  });

  it('automatically ends a media hold after thirty seconds', () => {
    const gate = createConsoleRequestPriorityGate({ backgroundLimit: 1 });
    gate.beginForegroundMedia();

    jest.advanceTimersByTime(30000 - 1);
    expect(gate.isForegroundPending()).toBe(true);
    expect(gate.tryStartBackground('speculative', 'image')).toBeNull();

    jest.advanceTimersByTime(1);

    expect(gate.isForegroundPending()).toBe(false);
    expect(gate.tryStartBackground('speculative', 'image')).not.toBeNull();
  });
});
