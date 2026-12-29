import {
  formatAggrTotalLines,
  formatToolCallCountCell,
  formatWorkerCpuCell,
  TOKEN_SESSION_COLUMN_START,
} from './ComposeDashboardUseCase';

const AGGREGATE_LINE = 'AGG';
const SESSION_LINE = ' '.repeat(TOKEN_SESSION_COLUMN_START) + 'SES';
const MERGED_LINE =
  AGGREGATE_LINE.padEnd(TOKEN_SESSION_COLUMN_START, ' ') + 'SES';

describe('dashboard worker metric cells', () => {
  it.each([
    [5062, '  5K'],
    [10462, ' 10K'],
    [120000, ' 99K'],
    [null, '   ?'],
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
  const anyString: unknown = expect.any(String);
  it.each([
    [AGGREGATE_LINE, SESSION_LINE, [MERGED_LINE, 'TOKEN HEADER']],
    [AGGREGATE_LINE, null, [AGGREGATE_LINE, 'TOKEN HEADER']],
    [null, SESSION_LINE, ['', SESSION_LINE, 'TOKEN HEADER']],
    [null, null, ['']],
  ])(
    'places totals before the token header for %p/%p',
    (aggregate, session, expected) => {
      expect(formatAggrTotalLines(aggregate, session)).toEqual(
        expected.map((line): unknown =>
          line === 'TOKEN HEADER' ? anyString : line,
        ),
      );
    },
  );
});
