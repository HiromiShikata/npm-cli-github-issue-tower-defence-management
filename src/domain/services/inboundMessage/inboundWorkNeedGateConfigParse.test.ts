import { parseInboundWorkNeedGateConfig } from './inboundWorkNeedGateConfigParse';

const validConfig = {
  model: 'claude-opus-5-5',
  skillsDirectoryPath: '/tmp/skills',
};

describe('parseInboundWorkNeedGateConfig', () => {
  it.each([
    { name: 'undefined', raw: undefined, expected: null },
    { name: 'null', raw: null, expected: null },
    { name: 'valid config', raw: validConfig, expected: validConfig },
  ])('$name', ({ raw, expected }) => {
    expect(parseInboundWorkNeedGateConfig(raw)).toEqual(expected);
  });

  it.each([
    { name: 'string root', raw: 'config' },
    { name: 'array root', raw: [] },
    { key: 'model', value: undefined },
    { key: 'model', value: '' },
    { key: 'skillsDirectoryPath', value: undefined },
    { key: 'skillsDirectoryPath', value: '' },
  ])(
    'throws for invalid root or naming an absent or empty $key',
    ({ key, value, raw }) => {
      if (raw !== undefined) {
        expect(() => parseInboundWorkNeedGateConfig(raw)).toThrow(Error);
        return;
      }
      const candidate = { ...validConfig, [key]: value };
      expect(() => parseInboundWorkNeedGateConfig(candidate)).toThrow(key);
    },
  );

  it.each(['model', 'skillsDirectoryPath'] as const)(
    'throws naming a non-string %s',
    (key) => {
      expect(() =>
        parseInboundWorkNeedGateConfig({ ...validConfig, [key]: 1 }),
      ).toThrow(key);
    },
  );

  it('does not read the old file path keys', () => {
    expect(() =>
      parseInboundWorkNeedGateConfig({
        model: 'model',
        dutiesFilePath: '/tmp/duties',
        userPromptTemplateFilePath: '/tmp/template',
      }),
    ).toThrow('skillsDirectoryPath');
  });
});
