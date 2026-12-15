import { parseInboundOperationsConfig } from './inboundOperationsConfigParse';

const rawWithSlack = (slack: unknown) => ({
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

const validSlack = {
  botTokenFilePath: '/bot-token',
  botUserId: 'U_BOT_TEST',
  channelTypes: ['private_channel'],
};

describe('parseInboundOperationsConfig slack section (pinned)', () => {
  it('requires botTokenFilePath, botUserId and channelTypes for an object slack section and returns null for an absent or null slack (table-driven)', () => {
    const rows: {
      name: string;
      slack: unknown;
      expectedError: string | null;
      expectedSlackNull: boolean;
    }[] = [
      {
        name: 'valid object slack section',
        slack: validSlack,
        expectedError: null,
        expectedSlackNull: false,
      },
      {
        name: 'slack absent',
        slack: undefined,
        expectedError: null,
        expectedSlackNull: true,
      },
      {
        name: 'slack null',
        slack: null,
        expectedError: null,
        expectedSlackNull: true,
      },
      {
        name: 'missing botTokenFilePath',
        slack: { ...validSlack, botTokenFilePath: undefined },
        expectedError: 'botTokenFilePath must be a non-empty string',
        expectedSlackNull: false,
      },
      {
        name: 'missing botUserId',
        slack: { ...validSlack, botUserId: undefined },
        expectedError: 'botUserId must be a non-empty string',
        expectedSlackNull: false,
      },
      {
        name: 'missing channelTypes',
        slack: { ...validSlack, channelTypes: undefined },
        expectedError:
          'channelTypes must be a non-empty array of unique channel types',
        expectedSlackNull: false,
      },
    ];
    for (const row of rows) {
      if (row.expectedError === null) {
        const parsed = parseInboundOperationsConfig(rawWithSlack(row.slack));
        if (row.expectedSlackNull) expect(parsed.slack).toBeNull();
        else expect(parsed.slack).not.toBeNull();
      } else {
        expect(() =>
          parseInboundOperationsConfig(rawWithSlack(row.slack)),
        ).toThrow(row.expectedError);
      }
    }
  });

  it('accepts a userTokenCookieFilePath only with userTokenFilePath (table-driven)', () => {
    const rows: {
      name: string;
      slack: unknown;
      expectedError: RegExp | null;
      expectedCookiePath: string | undefined;
    }[] = [
      {
        name: 'user token without cookie',
        slack: { ...validSlack, userTokenFilePath: '/user-token' },
        expectedError: null,
        expectedCookiePath: undefined,
      },
      {
        name: 'user token with cookie',
        slack: {
          ...validSlack,
          userTokenFilePath: '/user-token',
          userTokenCookieFilePath: '/user-cookie',
        },
        expectedError: null,
        expectedCookiePath: '/user-cookie',
      },
      {
        name: 'cookie without user token',
        slack: { ...validSlack, userTokenCookieFilePath: '/user-cookie' },
        expectedError:
          /userTokenCookieFilePath.*userTokenFilePath|userTokenFilePath.*userTokenCookieFilePath/,
        expectedCookiePath: undefined,
      },
    ];
    for (const row of rows) {
      if (row.expectedError !== null) {
        expect(() =>
          parseInboundOperationsConfig(rawWithSlack(row.slack)),
        ).toThrow(row.expectedError);
        continue;
      }
      const parsed = parseInboundOperationsConfig(rawWithSlack(row.slack));
      expect(parsed.slack?.userTokenCookieFilePath).toBe(
        row.expectedCookiePath,
      );
    }
  });
});
