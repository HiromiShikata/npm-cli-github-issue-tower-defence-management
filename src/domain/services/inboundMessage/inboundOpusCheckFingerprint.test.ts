import { inboundOpusCheckFingerprintSourceOf } from './inboundOpusCheckFingerprint';

describe('inbound Opus check fingerprint source', () => {
  const base = {
    gateModel: 'gate-model',
    gateSystemPrompt: 'gate-system-prompt',
    gateUserPromptTemplate: 'gate-user-prompt',
    rulesText: 'rules',
  };

  it.each([
    'gateModel',
    'gateSystemPrompt',
    'gateUserPromptTemplate',
    'rulesText',
  ] as const)('changes when %s changes', (key) => {
    const changed = { ...base, [key]: `${base[key]} changed` };
    expect(inboundOpusCheckFingerprintSourceOf(changed)).not.toBe(
      inboundOpusCheckFingerprintSourceOf(base),
    );
  });

  it('is deterministic for identical inputs and contains exactly the contract keys', () => {
    const source = inboundOpusCheckFingerprintSourceOf(base);
    expect(source).toBe(inboundOpusCheckFingerprintSourceOf({ ...base }));
    expect(JSON.parse(source)).toEqual(base);
    expect(source).toBe(
      '{"gateModel":"gate-model","gateSystemPrompt":"gate-system-prompt","gateUserPromptTemplate":"gate-user-prompt","rulesText":"rules"}',
    );
  });
});
