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
  it('parses Slack channel types and ignores unknown keys', () => {
    expect(parseInboundOperationsConfig({ ...valid, unknown: true })).toEqual({
      ...valid,
      slack: null,
    });
    expect(
      parseInboundOperationsConfig({
        ...valid,
        slack: {
          botTokenFilePath: '/tmp/token',
          botUserId: 'U0EXAMPLE',
          channelTypes: ['private_channel'],
        },
      }),
    ).toEqual({
      ...valid,
      slack: {
        botTokenFilePath: '/tmp/token',
        botUserId: 'U0EXAMPLE',
        channelTypes: ['private_channel'],
      },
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
      {
        ...valid,
        slack: {
          botTokenFilePath: '/tmp/token',
          botUserId: 'U',
          channelTypes: [],
        },
      },
      {
        ...valid,
        slack: {
          botTokenFilePath: '/tmp/token',
          botUserId: 'U',
          channelTypes: ['unknown_channel'],
        },
      },
      {
        ...valid,
        slack: {
          botTokenFilePath: '/tmp/token',
          botUserId: 'U',
          channelTypes: ['private_channel', 'private_channel'],
        },
      },
      {
        ...valid,
        slack: {
          botTokenFilePath: '/tmp/token',
          botUserId: 'U',
          channelTypes: 'private_channel',
        },
      },
    ];
    for (const raw of cases)
      expect(() => parseInboundOperationsConfig(raw)).toThrow();
  });
  it('rejects invalid channelTypes with a named error', () => {
    const channelTypesCases: unknown[] = [
      undefined,
      null,
      [],
      ['unknown_channel'],
      ['private_channel', 'private_channel'],
      'private_channel',
    ];
    for (const channelTypes of channelTypesCases) {
      expect(() =>
        parseInboundOperationsConfig({
          ...valid,
          slack: {
            botTokenFilePath: '/tmp/token',
            botUserId: 'U',
            channelTypes,
          },
        }),
      ).toThrow('channelTypes');
    }
  });
});
