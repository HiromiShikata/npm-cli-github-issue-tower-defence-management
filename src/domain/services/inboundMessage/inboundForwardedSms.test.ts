import { forwardedSmsOriginOf } from './inboundForwardedSms';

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
