import { parseInboundWorkNeedGateConfig } from './inboundWorkNeedGateConfigParse';

const validConfig = {
  model: 'claude-haiku-5-5',
  dutiesFilePath: '/tmp/duties.txt',
  userPromptTemplateFilePath: '/tmp/prompt.txt',
};
const requiredConfigKeys: readonly (keyof typeof validConfig)[] = [
  'model',
  'dutiesFilePath',
  'userPromptTemplateFilePath',
];

describe('parseInboundWorkNeedGateConfig', () => {
  it.each([
    { name: 'undefined', raw: undefined, expected: null },
    { name: 'valid config', raw: validConfig, expected: validConfig },
  ])('$name', ({ raw, expected }) => {
    expect(parseInboundWorkNeedGateConfig(raw)).toEqual(expected);
  });

  it.each(requiredConfigKeys)('throws when %s is missing', (key) => {
    const raw: Partial<typeof validConfig> = { ...validConfig };
    delete raw[key];
    expect(() => parseInboundWorkNeedGateConfig(raw)).toThrow(Error);
  });

  it.each(requiredConfigKeys)('throws when %s is not a string', (key) => {
    const raw = { ...validConfig, [key]: 1 };
    expect(() => parseInboundWorkNeedGateConfig(raw)).toThrow(Error);
  });
});
