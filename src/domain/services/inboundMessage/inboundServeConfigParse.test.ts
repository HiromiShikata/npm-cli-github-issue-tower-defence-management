import {
  inboundOwnMailboxAddressesOfConfigDocument,
  parseInboundServeConfig,
} from './inboundServeConfigParse';

const valid = {
  stateFilePath: '/tmp/inbound-state.json',
  sweepIntervalMinutes: 15,
  stallThresholdMinutes: 15,
  renewalMarginMinutes: 60,
  gmail: {
    mailboxAddress: 'user@example.com',
    topicName: 'projects/example/topics/inbound-gmail',
    subscriptionName: 'projects/example/subscriptions/inbound-gmail-pull',
    serviceAccountKeyFilePath: '/tmp/service-account.json',
    userOAuthCredentialsFilePath: '/tmp/oauth.json',
    receivedLabelNames: {
      recorded: 'recorded',
      newTask: 'new-task',
      noAction: 'no-action',
    },
  },
  chat: {
    mailboxUserName: 'users/1',
    subscriptionName: 'subscriptions/chat-1',
    targetResource: '//chat.googleapis.com/spaces/-',
    eventType: 'google.workspace.chat.message.v1.created',
    notificationTopicName: 'projects/example/topics/inbound-chat',
    subscriptionPullName: 'projects/example/subscriptions/inbound-chat-pull',
    serviceAccountKeyFilePath: '/tmp/service-account.json',
    userOAuthCredentialsFilePath: '/tmp/oauth.json',
  },
};

describe('parseInboundServeConfig', () => {
  it('parses a complete serve configuration', () => {
    expect(parseInboundServeConfig(valid)).toEqual(valid);
  });

  it('parses the optional calendar decline configuration exactly', () => {
    const parsed = parseInboundServeConfig({
      ...valid,
      calendarDecline: {
        ownerAddress: 'owner@example.test',
        internalDomains: ['example.test'],
      },
    });
    expect(parsed.calendarDecline).toEqual({
      ownerAddress: 'owner@example.test',
      internalDomains: ['example.test'],
    });
  });

  it('leaves absent calendar decline configuration undefined', () => {
    expect(parseInboundServeConfig(valid).calendarDecline).toBeUndefined();
  });

  it.each(['ownerAddress', 'internalDomains'])(
    'rejects calendar decline configuration missing %s',
    (key) => {
      const value =
        key === 'ownerAddress'
          ? { internalDomains: ['example.test'] }
          : { ownerAddress: 'owner@example.test' };
      expect(() =>
        parseInboundServeConfig({ ...valid, calendarDecline: value }),
      ).toThrow(`calendarDecline.${key}`);
    },
  );

  it('parses a valid optional consumed-code notice', () => {
    const configured = {
      ...valid,
      gmail: {
        ...valid.gmail,
        consumedCodeNotice: {
          subjectIncludesAny: ['verification code', 'one-time passcode'],
          labelName: 'consumed-code-label',
          waitMinutes: 5,
        },
      },
    };
    expect(parseInboundServeConfig(configured)).toEqual(configured);
  });

  it('leaves the optional consumed-code notice absent when it is not configured', () => {
    expect(parseInboundServeConfig(valid).gmail).not.toHaveProperty(
      'consumedCodeNotice',
    );
  });

  it('keeps chat service-account delegation settings when configured', () => {
    const parsed = parseInboundServeConfig({
      ...valid,
      chat: {
        ...valid.chat,
        chatServiceAccountKeyFilePath: '/tmp/chat-service-account.json',
        chatDelegatedUserEmail: 'mailbox.user@example.com',
      },
    });
    expect(parsed.chat).toEqual(
      expect.objectContaining({
        chatServiceAccountKeyFilePath: '/tmp/chat-service-account.json',
        chatDelegatedUserEmail: 'mailbox.user@example.com',
      }),
    );
  });

  it('accepts the released chat configuration without service-account delegation settings', () => {
    const parsed = parseInboundServeConfig(valid);
    expect(parsed.chat).not.toHaveProperty('chatServiceAccountKeyFilePath');
    expect(parsed.chat).not.toHaveProperty('chatDelegatedUserEmail');
  });

  it.each([
    { name: 'absent', value: undefined, expected: false },
    { name: 'false', value: false, expected: false },
    { name: 'true', value: true, expected: true },
  ])(
    'parses the DMARC aggregate all-pass skip flag when $name',
    ({ value, expected }) => {
      const raw = {
        ...valid,
        gmail: { ...valid.gmail, dmarcAggregateAllPassSkip: value },
      };
      const parsed = parseInboundServeConfig(raw);
      expect(parsed.gmail.dmarcAggregateAllPassSkip).toBe(expected);
    },
  );

  it('rejects a non-boolean DMARC aggregate all-pass skip flag', () => {
    const raw = {
      ...valid,
      gmail: { ...valid.gmail, dmarcAggregateAllPassSkip: 'true' },
    };
    expect(() => parseInboundServeConfig(raw)).toThrow(
      'dmarcAggregateAllPassSkip must be a boolean',
    );
  });

  it.each([
    {
      name: 'missing state path',
      raw: { ...valid, stateFilePath: '' },
      key: 'stateFilePath',
    },
    {
      name: 'missing sweep interval',
      raw: { ...valid, sweepIntervalMinutes: 0 },
      key: 'sweepIntervalMinutes',
    },
    {
      name: 'non-integer stall threshold',
      raw: { ...valid, stallThresholdMinutes: 1.5 },
      key: 'stallThresholdMinutes',
    },
    {
      name: 'missing Gmail section',
      raw: { ...valid, gmail: undefined },
      key: 'gmail',
    },
    {
      name: 'missing Chat section',
      raw: { ...valid, chat: undefined },
      key: 'chat',
    },
    {
      name: 'invalid received label',
      raw: {
        ...valid,
        gmail: {
          ...valid.gmail,
          receivedLabelNames: {
            ...valid.gmail.receivedLabelNames,
            noAction: '',
          },
        },
      },
      key: 'receivedLabelNames',
    },
    ...[
      {
        name: 'empty consumed-code subject list',
        consumedCodeNotice: {
          subjectIncludesAny: [],
          labelName: 'consumed-code-label',
          waitMinutes: 5,
        },
      },
      {
        name: 'non-string consumed-code subject entry',
        consumedCodeNotice: {
          subjectIncludesAny: [5],
          labelName: 'consumed-code-label',
          waitMinutes: 5,
        },
      },
      {
        name: 'empty consumed-code label name',
        consumedCodeNotice: {
          subjectIncludesAny: ['verification code'],
          labelName: '',
          waitMinutes: 5,
        },
      },
      {
        name: 'negative consumed-code wait',
        consumedCodeNotice: {
          subjectIncludesAny: ['verification code'],
          labelName: 'consumed-code-label',
          waitMinutes: -1,
        },
      },
      {
        name: 'non-finite consumed-code wait',
        consumedCodeNotice: {
          subjectIncludesAny: ['verification code'],
          labelName: 'consumed-code-label',
          waitMinutes: Infinity,
        },
      },
    ].map(({ name, consumedCodeNotice }) => ({
      name,
      raw: { ...valid, gmail: { ...valid.gmail, consumedCodeNotice } },
      key: 'consumedCodeNotice',
    })),
  ])('rejects $name and names $key', ({ raw, key }) => {
    expect(() => parseInboundServeConfig(raw)).toThrow(key);
  });
  it('parses optional forwarding addresses and leaves them absent when not configured', () => {
    expect(
      parseInboundServeConfig({
        ...valid,
        gmail: {
          ...valid.gmail,
          forwardingAddresses: ['forwarding-placeholder@gmail.com'],
        },
      }).gmail.forwardingAddresses,
    ).toEqual(['forwarding-placeholder@gmail.com']);
    expect(
      parseInboundServeConfig(valid).gmail.forwardingAddresses,
    ).toBeUndefined();
  });

  it('rejects a forwarding address list with an empty entry', () => {
    expect(() =>
      parseInboundServeConfig({
        ...valid,
        gmail: { ...valid.gmail, forwardingAddresses: [''] },
      }),
    ).toThrow('forwardingAddresses must be an array of non-empty strings');
  });
});

describe('inboundOwnMailboxAddressesOfConfigDocument', () => {
  const configDocumentWith = (gmail: Record<string, unknown>) => ({
    inboundMessageIngest: { serve: { gmail } },
  });

  it('lists the mailbox address first, then the configured forwarding addresses', () => {
    expect(
      inboundOwnMailboxAddressesOfConfigDocument(
        configDocumentWith({
          mailboxAddress: 'mailbox-placeholder@example.com',
          forwardingAddresses: ['forwarding-placeholder@gmail.com'],
        }),
      ),
    ).toEqual([
      'mailbox-placeholder@example.com',
      'forwarding-placeholder@gmail.com',
    ]);
  });

  it('lists only the mailbox address when no forwarding address is configured', () => {
    expect(
      inboundOwnMailboxAddressesOfConfigDocument(
        configDocumentWith({
          mailboxAddress: 'mailbox-placeholder@example.com',
        }),
      ),
    ).toEqual(['mailbox-placeholder@example.com']);
  });

  it('ignores forwarding entries that are not strings', () => {
    expect(
      inboundOwnMailboxAddressesOfConfigDocument(
        configDocumentWith({
          mailboxAddress: 'mailbox-placeholder@example.com',
          forwardingAddresses: [42, 'forwarding-placeholder@gmail.com'],
        }),
      ),
    ).toEqual([
      'mailbox-placeholder@example.com',
      'forwarding-placeholder@gmail.com',
    ]);
  });

  it('lists nothing when the serve section or the mailbox address is absent', () => {
    expect(inboundOwnMailboxAddressesOfConfigDocument({})).toEqual([]);
    expect(
      inboundOwnMailboxAddressesOfConfigDocument({
        inboundMessageIngest: {},
      }),
    ).toEqual([]);
    expect(
      inboundOwnMailboxAddressesOfConfigDocument(
        configDocumentWith({
          forwardingAddresses: ['forwarding-placeholder@gmail.com'],
        }),
      ),
    ).toEqual([]);
  });
});
