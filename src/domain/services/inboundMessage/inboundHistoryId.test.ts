import { advanceHistoryId, startHistoryIdBefore } from './inboundHistoryId';

describe('advanceHistoryId', () => {
  it.each([
    { current: null, candidate: '5', expected: '5' },
    { current: '5', candidate: null, expected: '5' },
    { current: '5', candidate: '9', expected: '9' },
    { current: '9', candidate: '5', expected: '9' },
    { current: '9', candidate: '10', expected: '10' },
    { current: '100', candidate: '99', expected: '100' },
  ])(
    '$current + $candidate => $expected',
    ({ current, candidate, expected }) => {
      expect(advanceHistoryId(current, candidate)).toBe(expected);
    },
  );
});

describe('startHistoryIdBefore', () => {
  it('returns one less than the smallest notification history id', () => {
    expect(startHistoryIdBefore(['120', '100', '300'])).toBe('99');
  });
});
