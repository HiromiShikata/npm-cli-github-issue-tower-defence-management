import type { InboundMessage } from '../../entities/inboundMessage/InboundMessage';
import {
  forwardedSmsOriginOf,
  withForwardedSmsOrigin,
} from './inboundForwardedSms';

const OWNER_ADDRESS = 'owner-placeholder@gmail.com';
const FORWARDING_ADDRESS = 'forwarding-placeholder@gmail.com';
const STRANGER_ADDRESS = 'stranger-placeholder@gmail.com';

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
      expected: {
        senderAddress: '191',
        senderDisplayName: null,
        forwardedSmsOrigin: '191',
      },
    },
    {
      name: 'a forwarding address in another letter case takes the origin as its sender',
      input: messageFrom(
        'Forwarding-Placeholder@Gmail.com',
        'SMS from 191',
        'From: 191\n\nnotice',
      ),
      expected: {
        senderAddress: '191',
        senderDisplayName: null,
        forwardedSmsOrigin: '191',
      },
    },
    {
      name: 'a forwarded SMS from a sender that is neither the mailbox nor a configured address takes the origin as its sender',
      input: messageFrom(
        STRANGER_ADDRESS,
        'SMS from 191',
        'From: 191\n\nnotice',
      ),
      expected: {
        senderAddress: '191',
        senderDisplayName: null,
        forwardedSmsOrigin: '191',
      },
    },
    {
      name: 'an owner mail that is not an SMS keeps its sender',
      input: messageFrom(OWNER_ADDRESS, 'Reply', 'From: 191\n\nnotice'),
      expected: {
        senderAddress: OWNER_ADDRESS,
        senderDisplayName: 'Display Name',
      },
    },
    {
      name: 'an SMS subject whose body From line names another origin keeps its sender',
      input: messageFrom(
        FORWARDING_ADDRESS,
        'SMS from 191',
        'From: 192\n\nnotice',
      ),
      expected: {
        senderAddress: FORWARDING_ADDRESS,
        senderDisplayName: 'Display Name',
      },
    },
    {
      name: 'a non-gmail message with an SMS subject keeps its sender',
      input: {
        ...messageFrom(
          FORWARDING_ADDRESS,
          'SMS from 191',
          'From: 191\n\nnotice',
        ),
        channel: 'chat' as const,
      },
      expected: {
        senderAddress: FORWARDING_ADDRESS,
        senderDisplayName: 'Display Name',
      },
    },
  ])('$name', ({ input, expected }) => {
    expect(withForwardedSmsOrigin(input)).toMatchObject(expected);
    expect(withForwardedSmsOrigin(input).forwardedSmsOrigin).toBe(
      expected.forwardedSmsOrigin,
    );
  });
});
