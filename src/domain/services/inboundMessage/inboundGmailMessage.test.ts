import {
  gmailMessageToInboundMessage as toInboundMessageForMailbox,
  gmailMessageToInboundMessageChecked,
} from './inboundGmailMessage';
import type { GmailMessageResource } from './inboundGmailMessage';
import { inboundMessageSkipReason } from './inboundMessageSkip';
import { inboundThreadAnswerOf } from './inboundThreadAnswer';

const gmailMessageToInboundMessage = (message: GmailMessageResource) =>
  toInboundMessageForMailbox(message, 'mailbox@example.com');

describe('gmailMessageToInboundMessage', () => {
  const sentByMailboxCases = [
    {
      name: 'treats SENT mail without a group header as mailbox-sent',
      from: 'Mailbox <mailbox@example.com>',
      labels: ['SENT'],
      headers: [],
      expected: true,
    },
    {
      name: 'treats SENT mail from an alias address without a group header as mailbox-sent',
      from: 'alias@example.com',
      labels: ['SENT'],
      headers: [],
      expected: true,
    },
    {
      name: 'does not treat group-relayed external mail carrying SENT as mailbox-sent',
      from: 'Sample Group <group@example.com>',
      labels: ['SENT', 'INBOX'],
      headers: [
        { name: 'X-Google-Group-Id', value: '123456789' },
        { name: 'X-Original-Sender', value: 'customer@example.org' },
      ],
      expected: false,
    },
    {
      name: 'does not treat group-relayed mail whose original sender is the mailbox as mailbox-sent',
      from: 'Sample Group <group@example.com>',
      labels: ['SENT'],
      headers: [
        { name: 'x-google-group-id', value: '123456789' },
        { name: 'X-Original-Sender', value: 'MAILBOX@example.com' },
      ],
      expected: false,
    },
    {
      name: 'does not use a display-name form of the original sender header',
      from: 'Sample Group <group@example.com>',
      labels: ['SENT'],
      headers: [
        { name: 'X-Google-Group-Id', value: '123456789' },
        { name: 'X-Original-Sender', value: 'Mailbox <mailbox@example.com>' },
      ],
      expected: false,
    },
    {
      name: 'does not fall back to the From address for group-relayed mail',
      from: 'mailbox@example.com',
      labels: ['SENT'],
      headers: [{ name: 'X-Google-Group-Id', value: '123456789' }],
      expected: false,
    },
    {
      name: 'does not treat group-relayed mail from another From address without an original sender header as mailbox-sent',
      from: 'group@example.com',
      labels: ['SENT'],
      headers: [{ name: 'X-Google-Group-Id', value: '123456789' }],
      expected: false,
    },
    {
      name: 'does not treat mail without the SENT label and without a group header as mailbox-sent',
      from: 'mailbox@example.com',
      labels: ['INBOX'],
      headers: [],
      expected: false,
    },
  ] satisfies {
    name: string;
    from: string;
    labels: string[];
    headers: { name: string; value: string }[];
    expected: boolean;
  }[];
  it.each(sentByMailboxCases)(
    '$name',
    ({ from, labels, headers, expected }) => {
      const result = toInboundMessageForMailbox(
        {
          id: 'classification',
          threadId: 'thread-classification',
          internalDate: '1734048000000',
          labelIds: labels,
          payload: { headers: [{ name: 'From', value: from }, ...headers] },
        },
        ' mailbox@example.com ',
      );
      expect(result.isSentByMailbox).toBe(expected);
    },
  );

  it('recognizes a legitimate group-relayed mailbox message through its Message-ID', async () => {
    const hasSentMessageWithRfcMessageId = jest.fn(
      async (rfcMessageId: string) =>
        rfcMessageId === '<own-sent@mail.example.com>',
    );
    const message = await gmailMessageToInboundMessageChecked(
      {
        id: 'legitimate-group',
        threadId: 'thread-legitimate-group',
        internalDate: '1734048000000',
        labelIds: ['INBOX'],
        payload: {
          headers: [
            { name: 'From', value: 'Sample Group <group@example.com>' },
            { name: 'X-Google-Group-Id', value: '123456789' },
            { name: 'X-Original-Sender', value: 'MAILBOX@example.com' },
            { name: 'Message-ID', value: '  <own-sent@mail.example.com>  ' },
          ],
        },
      },
      'mailbox@example.com',
      hasSentMessageWithRfcMessageId,
    );

    expect(message.isSentByMailbox).toBe(true);
    expect(hasSentMessageWithRfcMessageId).toHaveBeenCalledTimes(1);
    expect(hasSentMessageWithRfcMessageId).toHaveBeenCalledWith(
      '<own-sent@mail.example.com>',
    );
    expect(inboundThreadAnswerOf(message, [])).not.toBeNull();
    expect(inboundMessageSkipReason(message, [])).toBe('sentByMailbox');
  });

  it('does not recognize a group-relayed external copy without a sent mailbox copy', async () => {
    const hasSentMessageWithRfcMessageId = jest.fn().mockResolvedValue(false);
    const message = await gmailMessageToInboundMessageChecked(
      {
        id: 'external-group',
        threadId: 'thread-external-group',
        internalDate: '1734048000000',
        labelIds: ['SENT', 'INBOX'],
        payload: {
          headers: [
            { name: 'From', value: 'Sample Group <group@example.com>' },
            { name: 'X-Google-Group-Id', value: '123456789' },
            { name: 'Message-ID', value: '<external@mail.example.com>' },
          ],
        },
      },
      'mailbox@example.com',
      hasSentMessageWithRfcMessageId,
    );

    expect(message.isSentByMailbox).toBe(false);
    expect(hasSentMessageWithRfcMessageId).toHaveBeenCalledTimes(1);
  });

  it('does not look up a group-relayed message without a Message-ID', async () => {
    const hasSentMessageWithRfcMessageId = jest.fn().mockResolvedValue(true);
    const message = await gmailMessageToInboundMessageChecked(
      {
        id: 'group-without-message-id',
        threadId: 'thread-group-without-message-id',
        internalDate: '1734048000000',
        labelIds: ['SENT'],
        payload: {
          headers: [
            { name: 'From', value: 'Sample Group <group@example.com>' },
            { name: 'X-Google-Group-Id', value: '123456789' },
          ],
        },
      },
      'mailbox@example.com',
      hasSentMessageWithRfcMessageId,
    );

    expect(message.isSentByMailbox).toBe(false);
    expect(hasSentMessageWithRfcMessageId).not.toHaveBeenCalled();
  });

  it.each([
    {
      name: 'keeps SENT mail marked as mailbox-sent',
      labels: ['SENT'],
      expected: true,
    },
    {
      name: 'keeps non-SENT mail marked as incoming',
      labels: ['INBOX'],
      expected: false,
    },
  ])(
    '$name without a group header and without a lookup',
    async ({ labels, expected }) => {
      const hasSentMessageWithRfcMessageId = jest.fn();
      const message = await gmailMessageToInboundMessageChecked(
        {
          id: 'non-group',
          threadId: 'thread-non-group',
          internalDate: '1734048000000',
          labelIds: labels,
          payload: { headers: [{ name: 'From', value: 'sender@example.com' }] },
        },
        'mailbox@example.com',
        hasSentMessageWithRfcMessageId,
      );

      expect(message.isSentByMailbox).toBe(expected);
      expect(hasSentMessageWithRfcMessageId).not.toHaveBeenCalled();
    },
  );

  it('propagates a Message-ID lookup rejection unchanged', async () => {
    const error = new Error('sent message lookup failed');
    const hasSentMessageWithRfcMessageId = jest.fn().mockRejectedValue(error);

    await expect(
      gmailMessageToInboundMessageChecked(
        {
          id: 'lookup-error',
          threadId: 'thread-lookup-error',
          internalDate: '1734048000000',
          payload: {
            headers: [
              { name: 'X-Google-Group-Id', value: '123456789' },
              { name: 'Message-ID', value: '<lookup-error@mail.example.com>' },
            ],
          },
        },
        'mailbox@example.com',
        hasSentMessageWithRfcMessageId,
      ),
    ).rejects.toBe(error);
  });

  const cases = [
    {
      name: 'decodes plain text and parses sender address',
      message: {
        id: 'm1',
        threadId: 't1',
        internalDate: '1734048000000',
        labelIds: ['INBOX'],
        payload: {
          headers: [
            { name: 'From', value: 'Sender Name <sender@example.com>' },
            { name: 'Subject', value: 'Hello' },
          ],
          mimeType: 'text/plain',
          body: { data: Buffer.from('plain body').toString('base64url') },
        },
      },
      expected: {
        messageId: 'm1',
        channel: 'gmail',
        conversationId: 't1',
        senderAddress: 'sender@example.com',
        senderDisplayName: 'Sender Name',
        sentAtIso: '2024-12-13T00:00:00.000Z',
        subject: 'Hello',
        body: 'plain body',
        labelIds: ['INBOX'],
        isSentByMailbox: false,
      },
    },
    {
      name: 'falls back to stripped html and marks sent mail',
      message: {
        id: 'm2',
        threadId: 't2',
        internalDate: '1734048000000',
        labelIds: ['SENT'],
        payload: {
          headers: [{ name: 'From', value: 'sender@example.com' }],
          mimeType: 'text/html',
          body: {
            data: Buffer.from('<p>html <b>body</b></p>').toString('base64url'),
          },
        },
      },
      expected: {
        messageId: 'm2',
        channel: 'gmail',
        conversationId: 't2',
        senderAddress: 'sender@example.com',
        senderDisplayName: null,
        sentAtIso: '2024-12-13T00:00:00.000Z',
        subject: '',
        body: 'html body',
        labelIds: ['SENT'],
        isSentByMailbox: true,
      },
    },
  ] satisfies {
    name: string;
    message: GmailMessageResource;
    expected: object;
  }[];
  it.each(cases)('$name', ({ message, expected }) => {
    expect(gmailMessageToInboundMessage(message)).toEqual(expected);
  });

  const bodyLimitCases = [
    {
      name: 'caps decoded plain text at 500000 characters',
      mimeType: 'text/plain',
      decodedBody: 'p'.repeat(500001),
      expectedBody: 'p'.repeat(500000),
    },
    {
      name: 'caps stripped html text from the first 500000 decoded characters',
      mimeType: 'text/html',
      decodedBody: `<p>${'a'.repeat(600000)}</p>`,
      expectedBody: 'a'.repeat(499997),
    },
  ] satisfies {
    name: string;
    mimeType: 'text/plain' | 'text/html';
    decodedBody: string;
    expectedBody: string;
  }[];
  it.each(bodyLimitCases)(
    '$name',
    ({ mimeType, decodedBody, expectedBody }) => {
      const result = gmailMessageToInboundMessage({
        id: 'body-limit',
        threadId: 'thread-body-limit',
        internalDate: '1734048000000',
        payload: {
          mimeType,
          body: { data: Buffer.from(decodedBody).toString('base64url') },
        },
      });

      expect(result.body).toBe(expectedBody);
      expect(result.body.length).toBeLessThanOrEqual(500000);
    },
  );

  it('removes quoted display-name syntax while preserving the address', () => {
    const result = gmailMessageToInboundMessage({
      id: 'm3',
      threadId: 't3',
      internalDate: '1734048000000',
      payload: {
        headers: [{ name: 'From', value: '"山田 太郎" <a@example.com>' }],
      },
    });
    expect(result.senderAddress).toBe('a@example.com');
    expect(result.senderDisplayName).toBe('山田 太郎');
  });

  it('unescapes quotes in a quoted sender display name', () => {
    const result = gmailMessageToInboundMessage({
      id: 'm4',
      threadId: 't4',
      internalDate: '1734048000000',
      payload: {
        headers: [{ name: 'From', value: '"Foo \\"Bar\\"" <a@b.co>' }],
      },
    });
    expect(result.senderDisplayName).toBe('Foo "Bar"');
  });

  it('unescapes backslashes in a quoted sender display name', () => {
    const result = gmailMessageToInboundMessage({
      id: 'm5',
      threadId: 't5',
      internalDate: '1734048000000',
      payload: {
        headers: [{ name: 'From', value: '"Back\\\\slash" <a@b.co>' }],
      },
    });
    expect(result.senderDisplayName).toBe('Back\\slash');
  });

  it('pins normal HTML tag stripping', () => {
    const result = gmailMessageToInboundMessage({
      id: 'html-pinned',
      threadId: 'thread-html-pinned',
      internalDate: '1734048000000',
      payload: {
        mimeType: 'text/html',
        body: {
          data: Buffer.from('<div>Hello <strong>world</strong></div>').toString(
            'base64url',
          ),
        },
      },
    });
    expect(result.body).toBe('Hello world');
  });

  it('keeps the destination URL from an HTML link in the inbound body', () => {
    const result = gmailMessageToInboundMessage({
      id: 'html-link',
      threadId: 'thread-html-link',
      internalDate: '1734048000000',
      payload: {
        mimeType: 'text/html',
        body: {
          data: Buffer.from(
            '<p>Open <a href="https://example.com/request">the request</a></p>',
          ).toString('base64url'),
        },
      },
    });

    expect(result.body).toContain('https://example.com/request');
  });

  it('parses an unterminated anchor flood of 150000 characters within one second', () => {
    const body = '<a '.repeat(50000);
    const startedAt = performance.now();
    gmailMessageToInboundMessage({
      id: 'html-anchor-flood',
      threadId: 'thread-html-anchor-flood',
      internalDate: '1734048000000',
      payload: {
        mimeType: 'text/html',
        body: { data: Buffer.from(body).toString('base64url') },
      },
    });
    expect(performance.now() - startedAt).toBeLessThan(1000);
  });

  it('scales HTML parsing linearly for an unterminated tag sequence', () => {
    const elapsedFor = (size: number): number => {
      const body = '<'.repeat(size);
      const startedAt = performance.now();
      gmailMessageToInboundMessage({
        id: `html-scale-${size}`,
        threadId: `thread-html-scale-${size}`,
        internalDate: '1734048000000',
        payload: {
          mimeType: 'text/html',
          body: { data: Buffer.from(body).toString('base64url') },
        },
      });
      return performance.now() - startedAt;
    };
    const median = (values: number[]): number => {
      const sorted = [...values].sort((left, right) => left - right);
      return sorted[Math.floor(sorted.length / 2)];
    };
    elapsedFor(4000);
    const small = median([4000, 4000, 4000].map(elapsedFor));
    const large = median([16000, 16000, 16000].map(elapsedFor));
    expect(large / Math.max(small, 0.01)).toBeLessThan(10);
  });
});
