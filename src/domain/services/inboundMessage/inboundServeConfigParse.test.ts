import { parseInboundServeConfig } from './inboundServeConfigParse';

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
  ])('rejects $name and names $key', ({ raw, key }) => {
    expect(() => parseInboundServeConfig(raw)).toThrow(key);
  });
});
