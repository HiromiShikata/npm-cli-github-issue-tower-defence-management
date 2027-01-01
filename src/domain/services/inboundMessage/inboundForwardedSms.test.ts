import type { InboundMessage } from '../../entities/inboundMessage/InboundMessage';
import {
  forwardedSmsOriginOf,
  withForwardedSmsOrigin,
} from './inboundForwardedSms';
import { inboundOwnMailboxAddressesOfConfigDocument } from './inboundServeConfigParse';

const OWNER_ADDRESS = 'owner-placeholder@gmail.com';
const FORWARDING_ADDRESS = 'forwarding-placeholder@gmail.com';
const MAILBOX_ADDRESS = 'mailbox-placeholder@example.com';

const messageFrom = (
  senderAddress: string,
  subject: string,
  body: string,
): InboundMessage => ({
  messageId: 'message-0001',
  channel: 'gmail',
  conversationId: 'thread-0001',
  senderAddress,
  senderDisplayName: 'Display Name',
  sentAtIso: '2026-12-31T09:52:48.000Z',
  subject,
  body,
  labelIds: [],
  isSentByMailbox: false,
});

describe('forwardedSmsOriginOf', () => {
  it.each([
    {
      name: 'a numeric origin named by the subject and the first body line',
      input: {
        channel: 'gmail' as const,
        subject: 'SMS from 191',
        body: 'From: 191\n\nCarrier notice: the allowance is used up.',
      },
      expected: '191',
    },
    {
      name: 'a named origin with Windows line endings',
      input: {
        channel: 'gmail' as const,
        subject: 'SMS from EXAMPLE-NAME',
        body: 'From: EXAMPLE-NAME\r\n\r\nnotice',
      },
      expected: 'EXAMPLE-NAME',
    },
    {
      name: 'a body with leading blank lines before the From line',
      input: {
        channel: 'gmail' as const,
        subject: 'SMS from EXAMPLE NAME',
        body: '\n\nFrom: EXAMPLE NAME\n\nnotice',
      },
      expected: 'EXAMPLE NAME',
    },
    {
      name: 'a subject origin the body From line does not repeat',
      input: {
        channel: 'gmail' as const,
        subject: 'SMS from 191',
        body: 'From: 192\n\nnotice',
      },
      expected: null,
    },
    {
      name: 'a subject without the SMS prefix',
      input: {
        channel: 'gmail' as const,
        subject: 'Reply to 191',
        body: 'From: 191\n\nnotice',
      },
      expected: null,
    },
    {
      name: 'a body without a From line',
      input: {
        channel: 'gmail' as const,
        subject: 'SMS from 191',
        body: 'notice',
      },
      expected: null,
    },
    {
      name: 'a message from a non-mail channel',
      input: {
        channel: 'chat' as const,
        subject: 'SMS from 191',
        body: 'From: 191',
      },
      expected: null,
    },
  ])('returns $expected for $name', ({ input, expected }) => {
    expect(forwardedSmsOriginOf(input)).toBe(expected);
  });
});

describe('withForwardedSmsOrigin', () => {
  it.each([
    {
      name: 'an owner-sent forwarded SMS takes the origin as its sender',
      input: messageFrom(OWNER_ADDRESS, 'SMS from 191', 'From: 191\n\nnotice'),
      ownMailboxAddresses: [OWNER_ADDRESS],
      expected: {
        senderAddress: '191',
        senderDisplayName: null,
        forwardedSmsOrigin: '191',
      },
    },
    {
      name: 'a forwarding address other than the mailbox takes the origin as its sender',
      input: messageFrom(
        FORWARDING_ADDRESS,
        'SMS from 191',
        'From: 191\n\nnotice',
      ),
      ownMailboxAddresses: [MAILBOX_ADDRESS, FORWARDING_ADDRESS],
      expected: {
        senderAddress: '191',
        senderDisplayName: null,
        forwardedSmsOrigin: '191',
      },
    },
    {
      name: 'the owner address is matched case-insensitively',
      input: messageFrom(
        'Owner-Placeholder@Gmail.com',
        'SMS from 191',
        'From: 191\n\nnotice',
      ),
      ownMailboxAddresses: [OWNER_ADDRESS],
      expected: {
        senderAddress: '191',
        senderDisplayName: null,
        forwardedSmsOrigin: '191',
      },
    },
    {
      name: 'a forwarded-looking mail from another sender keeps its sender',
      input: messageFrom(
        'stranger-placeholder@gmail.com',
        'SMS from 191',
        'From: 191\n\nnotice',
      ),
      ownMailboxAddresses: [OWNER_ADDRESS],
      expected: {
        senderAddress: 'stranger-placeholder@gmail.com',
        senderDisplayName: 'Display Name',
      },
    },
    {
      name: 'an owner mail that is not an SMS keeps its sender',
      input: messageFrom(OWNER_ADDRESS, 'Reply', 'From: 191\n\nnotice'),
      ownMailboxAddresses: [OWNER_ADDRESS],
      expected: {
        senderAddress: OWNER_ADDRESS,
        senderDisplayName: 'Display Name',
      },
    },
  ])('$name', ({ input, ownMailboxAddresses, expected }) => {
    expect(withForwardedSmsOrigin(input, ownMailboxAddresses)).toMatchObject(
      expected,
    );
    expect(
      withForwardedSmsOrigin(input, ownMailboxAddresses).forwardedSmsOrigin,
    ).toBe(expected.forwardedSmsOrigin);
  });
});

describe('withForwardedSmsOrigin with the configured sender list', () => {
  const configDocument = {
    inboundMessageIngest: {
      serve: {
        gmail: {
          mailboxAddress: MAILBOX_ADDRESS,
          forwardingAddresses: [FORWARDING_ADDRESS],
        },
      },
    },
  };

  it('takes the origin for a forwarding address read from the configuration', () => {
    const ownMailboxAddresses =
      inboundOwnMailboxAddressesOfConfigDocument(configDocument);

    expect(
      withForwardedSmsOrigin(
        messageFrom(FORWARDING_ADDRESS, 'SMS from 191', 'From: 191\n\nnotice'),
        ownMailboxAddresses,
      ),
    ).toMatchObject({
      senderAddress: '191',
      forwardedSmsOrigin: '191',
    });
  });

  it('keeps the sender of a forwarded-looking mail whose address is not in the configured list', () => {
    const ownMailboxAddresses =
      inboundOwnMailboxAddressesOfConfigDocument(configDocument);

    expect(
      withForwardedSmsOrigin(
        messageFrom(
          'stranger-placeholder@gmail.com',
          'SMS from 191',
          'From: 191\n\nnotice',
        ),
        ownMailboxAddresses,
      ),
    ).toMatchObject({
      senderAddress: 'stranger-placeholder@gmail.com',
      forwardedSmsOrigin: undefined,
    });
  });
});
