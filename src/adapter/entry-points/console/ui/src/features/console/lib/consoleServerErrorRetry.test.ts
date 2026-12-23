import {
  isServerErrorStatus,
  serverErrorRetryDelayMs,
} from './consoleServerErrorRetry';

describe('server error status', () => {
  it.each([
    [499, false],
    [500, true],
    [502, true],
    [503, true],
    [504, true],
    [599, true],
    [600, false],
    [404, false],
    [429, false],
    [Number.NaN, false],
    [500.5, false],
  ])('classifies %s as %s', (status, expected) => {
    expect(isServerErrorStatus(status)).toBe(expected);
  });
});

describe('server error retry delay', () => {
  it.each([
    [1, 1000],
    [2, 2000],
    [3, 4000],
    [6, 32000],
    [7, 60000],
    [8, 60000],
    [50, 60000],
  ])('returns %s ms for failure %s', (failureCount, expected) => {
    expect(serverErrorRetryDelayMs(failureCount)).toBe(expected);
  });
});
