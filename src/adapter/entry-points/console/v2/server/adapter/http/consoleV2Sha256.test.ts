import { sha256Hex } from './consoleV2Sha256';

describe('sha256Hex', () => {
  it('returns the hex SHA-256 digest of the UTF-8 bytes of the value', () => {
    expect(sha256Hex('abc')).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
  });
});
