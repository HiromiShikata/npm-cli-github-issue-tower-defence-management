import { parseInboundOperationsConfig } from './inboundOperationsConfigParse';

const rawWithSlack = (slack: Record<string, unknown>) => ({
  stateDirectoryPath: '/state',
  opusCheck: { model: 'claude-opus-5-5', rulesFilePath: '/rules.txt' },
  projects: [
    {
      projectCode: 'example',
      projectUrl: 'https://github.com/orgs/example/projects/1',
    },
  ],
  slack,
});

const baseSlack = {
  botTokenFilePath: '/bot-token',
  botUserId: 'U_BOT_TEST',
  channelTypes: ['private_channel'],
};

describe('parseInboundOperationsConfig slack.userTokenFilePath', () => {
  it('accepts an absent or non-empty string userTokenFilePath and rejects an empty string or a non-string (table-driven)', () => {
    const rows: {
      name: string;
      slack: Record<string, unknown>;
      accepted: boolean;
    }[] = [
      { name: 'absent', slack: { ...baseSlack }, accepted: true },
      {
        name: 'non-empty string',
        slack: { ...baseSlack, userTokenFilePath: '/user-token' },
        accepted: true,
      },
      {
        name: 'empty string',
        slack: { ...baseSlack, userTokenFilePath: '' },
        accepted: false,
      },
      {
        name: 'number',
        slack: { ...baseSlack, userTokenFilePath: 123 },
        accepted: false,
      },
      {
        name: 'boolean',
        slack: { ...baseSlack, userTokenFilePath: true },
        accepted: false,
      },
    ];
    for (const row of rows) {
      const parse = () => parseInboundOperationsConfig(rawWithSlack(row.slack));
      if (row.accepted) expect(parse).not.toThrow();
      else expect(parse).toThrow();
    }
  });
});
