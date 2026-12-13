import { parseInboundOperationsConfig } from './inboundOperationsConfigParse';

const valid = {
  stateDirectoryPath: '/tmp/state',
  opusCheck: { model: 'opus', rulesFilePath: '/tmp/rules' },
  projects: [
    {
      projectCode: 'example',
      projectUrl: 'https://github.com/example-org/example-tasks/issues/1',
    },
  ],
};
describe('parseInboundOperationsConfig', () => {
  it('parses optional Slack and ignores unknown keys', () => {
    expect(parseInboundOperationsConfig({ ...valid, unknown: true })).toEqual({
      ...valid,
      slack: null,
    });
    expect(
      parseInboundOperationsConfig({
        ...valid,
        slack: { botTokenFilePath: '/tmp/token', botUserId: 'U0EXAMPLE' },
      }),
    ).toEqual({
      ...valid,
      slack: { botTokenFilePath: '/tmp/token', botUserId: 'U0EXAMPLE' },
    });
  });
  it('rejects every named invalid shape', () => {
    const cases = [
      null,
      {},
      { ...valid, stateDirectoryPath: '' },
      { ...valid, opusCheck: null },
      { ...valid, opusCheck: { model: '', rulesFilePath: '/x' } },
      { ...valid, projects: [] },
      {
        ...valid,
        projects: [{ projectCode: '', projectUrl: 'https://github.com/x/y' }],
      },
      {
        ...valid,
        projects: [{ projectCode: 'x', projectUrl: 'http://example.invalid' }],
      },
      {
        ...valid,
        projects: [
          { projectCode: 'x', projectUrl: 'https://github.com/x/y' },
          { projectCode: 'x', projectUrl: 'https://github.com/x/z' },
        ],
      },
      { ...valid, slack: { botTokenFilePath: '', botUserId: 'U' } },
    ];
    for (const raw of cases)
      expect(() => parseInboundOperationsConfig(raw)).toThrow();
  });
});
