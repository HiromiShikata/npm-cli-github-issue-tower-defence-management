import {
  formatAggrTotalLines,
  formatToolCallCountCell,
  formatWorkerCpuCell,
} from './ComposeDashboardUseCase';

describe('dashboard worker metric cells', () => {
  it.each([
    [5062, '  5K'],
    [10462, ' 10K'],
    [120000, ' 99K'],
    [null, '  ?'],
  ])('formats tool count %p as %s', (count, expected) => {
    expect(formatToolCallCountCell(count)).toBe(expected);
  });

  it.each([
    [65.4, ' 65'],
    [99.9, ' 99'],
    [null, '  ?'],
  ])('formats worker CPU %p as %s', (percent, expected) => {
    expect(formatWorkerCpuCell(percent)).toBe(expected);
  });
});

describe('aggregate token lines', () => {
  it.each([
    ['aggregate', 'session', ['aggregate', 'session']],
    ['aggregate', null, ['aggregate', 'TOKEN HEADER']],
    [null, 'session', ['', 'session', 'TOKEN HEADER']],
    [null, null, ['']],
  ])('places totals before the token header for %p/%p', (aggregate, session, expectedPrefix) => {
    expect(formatAggrTotalLines(aggregate, session)).toEqual(
      expectedPrefix.map((line) => (line === 'TOKEN HEADER' ? expect.any(String) : line)),
    );
  });
});
