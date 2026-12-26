import {
  createConsoleRequestPriorityGate,
  runWhenConsoleForegroundIdle,
} from './consoleRequestPriorityGate';

describe('console foreground media resume', () => {
  it('resumes the row prefetch only after foreground media becomes idle', () => {
    const gate = createConsoleRequestPriorityGate({ backgroundLimit: 1 });
    const endMediaHold = gate.beginForegroundMedia();
    const resumeRowPrefetch = jest.fn();

    runWhenConsoleForegroundIdle(resumeRowPrefetch, gate);
    expect(resumeRowPrefetch).not.toHaveBeenCalled();

    endMediaHold();

    expect(resumeRowPrefetch).toHaveBeenCalledTimes(1);
  });
});
