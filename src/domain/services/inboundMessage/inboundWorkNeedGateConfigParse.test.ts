import { parseInboundWorkNeedGateConfig } from './inboundWorkNeedGateConfigParse';

const validConfig = {
  model: 'claude-haiku-5-5',
  dutiesFilePath: '/tmp/duties.txt',
  userPromptTemplateFilePath: '/tmp/prompt.txt',
};

describe('parseInboundWorkNeedGateConfig', () => {
  it.each([
    { name: 'undefined', raw: undefined, expected: null },
    { name: 'valid config', raw: validConfig, expected: validConfig },
  ])('$name', ({ raw, expected }) => {
    expect(parseInboundWorkNeedGateConfig(raw)).toEqual(expected);
  });

  it.each([
    'model',
    'dutiesFilePath',
    'userPromptTemplateFilePath',
  ])('throws when %s is missing', (key) => {
    const raw = { ...validConfig };
    delete raw[key as keyof typeof raw];
    expect(() => parseInboundWorkNeedGateConfig(raw)).toThrow(Error);
  });

  it.each([
    'model',
    'dutiesFilePath',
    'userPromptTemplateFilePath',
  ])('throws when %s is not a string', (key) => {
    const raw = { ...validConfig, [key]: 1 };
    expect(() => parseInboundWorkNeedGateConfig(raw)).toThrow(Error);
  });
});
