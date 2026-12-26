import { inboundOpusCheckFingerprintOf } from './inboundOpusCheckFingerprintHash';

describe('inbound Opus check fingerprint hash', () => {
  it('returns deterministic lowercase sha256 hex and changes with the source', () => {
    const hash = inboundOpusCheckFingerprintOf('fictional source');
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(inboundOpusCheckFingerprintOf('fictional source')).toBe(hash);
    expect(
      inboundOpusCheckFingerprintOf('different fictional source'),
    ).not.toBe(hash);
  });
});
