import { computeBodyDigest } from './consoleBodyDigest';

describe('computeBodyDigest', () => {
  it.each([
    ['', 'bdcb81aee8d83'],
    ['hello', '106f3a63cd7226'],
    ['digest me', '1c56aa8e831a66'],
  ])('returns the known digest for %j', (body, expected) => {
    expect(computeBodyDigest(body)).toBe(expected);
  });

  it('is stable and distinguishes different bodies', () => {
    expect(computeBodyDigest('same body')).toBe(computeBodyDigest('same body'));
    expect(computeBodyDigest('same body')).not.toBe(
      computeBodyDigest('different body'),
    );
  });
});
