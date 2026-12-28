import { gmailMessageToInboundMessage } from './inboundGmailMessage';
import type { GmailMessageResource } from './inboundGmailMessage';

const gmailMessage = (toHeader?: string): GmailMessageResource => ({
  id: 'synthetic-message-940001',
  threadId: 'synthetic-thread-940001',
  internalDate: '1798416000000',
  payload: {
    headers: [
      { name: 'From', value: 'sender@example.com' },
      ...(toHeader === undefined ? [] : [{ name: 'To', value: toHeader }]),
    ],
  },
});

describe('gmailMessageToInboundMessage To header parsing', () => {
  it.each([
    {
      name: 'records a bare address',
      toHeader: 'recipient@example.com',
      expected: ['recipient@example.com'],
    },
    {
      name: 'removes a display name from an address',
      toHeader: 'Synthetic Recipient <recipient@example.com>',
      expected: ['recipient@example.com'],
    },
    {
      name: 'records every comma-separated address',
      toHeader:
        'First Recipient <first@example.com>, second@example.org, Third Recipient <third@example.com>',
      expected: [
        'first@example.com',
        'second@example.org',
        'third@example.com',
      ],
    },
    {
      name: 'leaves the addresses undefined when To is missing or empty',
      toHeader: '',
      expected: undefined,
    },
  ])('$name', ({ toHeader, expected }) => {
    const result = gmailMessageToInboundMessage(gmailMessage(toHeader));

    expect(result.toAddresses).toEqual(expected);
  });
});
