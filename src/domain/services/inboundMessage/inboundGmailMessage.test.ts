import {
  gmailMessageToInboundMessage,
  gmailMessageToInboundMessageWithThreadHeaders,
} from './inboundGmailMessage';
import type { GmailMessageResource } from './inboundGmailMessage';

describe('gmailMessageToInboundMessage', () => {
  const sentByMailboxCases: {
    name: string;
    from?: string;
    labels: string[];
    headers: { name: string; value: string }[];
    expected: boolean;
  }[] = [
    {
      name: 'treats group-relayed mail with SENT and mailbox original sender as incoming',
      labels: ['SENT'],
      headers: [
        { name: 'X-Google-Group-Id', value: '123456789' },
        { name: 'X-Original-Sender', value: 'mailbox@example.com' },
      ],
      expected: false,
    },
    {
      name: 'treats group-relayed mail with SENT and external original sender as incoming',
      labels: ['SENT'],
      headers: [
        { name: 'X-Google-Group-Id', value: '123456789' },
        { name: 'X-Original-Sender', value: 'customer@example.org' },
      ],
      expected: false,
    },
    {
      name: 'treats group-relayed mail without SENT as incoming',
      labels: ['INBOX'],
      headers: [{ name: 'X-Google-Group-Id', value: '123456789' }],
      expected: false,
    },
    {
      name: 'treats mail with SENT and without a group header as mailbox-sent',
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
      name: 'does not treat group-relayed mail from another From address without an original sender header as mailbox-sent',
      from: 'group@example.com',
      labels: ['SENT'],
      headers: [{ name: 'X-Google-Group-Id', value: '123456789' }],
      expected: false,
    },
    {
      name: 'treats mail without SENT and without a group header as incoming',
      labels: ['INBOX'],
      headers: [],
      expected: false,
    },
    ...[
      'Invitation: Weekly sync',
      'Updated invitation: Weekly sync',
      'New invitation: Weekly sync',
      'Canceled event: Weekly sync',
      '招待状Weekly sync',
      '更新された招待Weekly sync',
      'キャンセルされた予定Weekly sync',
    ].map((subject) => ({
      name: `keeps SENT Calendar ${subject} as mailbox-sent`,
      from: 'Mailbox <mailbox@example.com>',
      labels: ['SENT'],
      headers: [
        {
          name: 'Sender',
          value: 'Google Calendar <calendar-notification@google.com>',
        },
        { name: 'Subject', value: subject },
      ],
      expected: true,
    })),
    ...[
      {
        name: 'keeps the own-event Calendar invitation as mailbox-sent',
        subject:
          '招待: Weekly sync - 2026/12/20 (日) 10:00 ～ 10:30 (JST) (guest@example.com)',
      },
      {
        name: 'keeps a Calendar cancellation notice as mailbox-sent',
        subject:
          '予定のキャンセル: Weekly sync - 2026/12/20 (日) 10:00 ～ 10:30 (JST)',
      },
      {
        name: 'keeps an arbitrary Calendar notice as mailbox-sent',
        subject: 'Weekly sync reminder',
      },
      {
        name: 'keeps a Calendar notice containing a booking phrase as mailbox-sent',
        subject: 'Re: 予約が完了しました: Weekly sync',
      },
    ].map(({ name, subject }) => ({
      name,
      from: 'Mailbox <mailbox@example.com>',
      labels: ['SENT'],
      headers: [
        {
          name: 'Sender',
          value: 'Google Calendar <calendar-notification@google.com>',
        },
        { name: 'Subject', value: subject },
      ],
      expected: true,
    })),
    {
      name: 'keeps SENT Calendar RSVP notices as mailbox-sent',
      from: 'Mailbox <mailbox@example.com>',
      labels: ['SENT'],
      headers: [
        { name: 'Sender', value: 'calendar-notification@google.com' },
        {
          name: 'Subject',
          value:
            'Accepted: Weekly sync @ Wed 30 Dec 2026 3pm - 3:30pm (GMT+9) (Calendar Owner)',
        },
      ],
      expected: true,
    },
    {
      name: 'keeps SENT booking mail without a Sender header as mailbox-sent',
      from: 'Mailbox <mailbox@example.com>',
      labels: ['SENT'],
      headers: [
        {
          name: 'Subject',
          value:
            '予約が完了しました: Weekly sync (Booker Name) - 2026/12/22 (火) 17:00 ～ 18:00 (JST) (Mailbox Owner)',
        },
      ],
      expected: true,
    },
    {
      name: 'keeps SENT booking mail from another Sender as mailbox-sent',
      from: 'Mailbox <mailbox@example.com>',
      labels: ['SENT'],
      headers: [
        { name: 'Sender', value: 'other@example.com' },
        {
          name: 'Subject',
          value:
            '予約が完了しました: Weekly sync (Booker Name) - 2026/12/22 (火) 17:00 ～ 18:00 (JST) (Mailbox Owner)',
        },
      ],
      expected: true,
    },
    {
      name: 'keeps SENT booking mail from a look-alike Sender as mailbox-sent',
      from: 'Mailbox <mailbox@example.com>',
      labels: ['SENT'],
      headers: [
        {
          name: 'Sender',
          value: 'calendar-notification@google.com.example.net',
        },
        {
          name: 'Subject',
          value:
            '予約が完了しました: Weekly sync (Booker Name) - 2026/12/22 (火) 17:00 ～ 18:00 (JST) (Mailbox Owner)',
        },
      ],
      expected: true,
    },
    {
      name: 'keeps SENT booking mail from an evil look-alike Sender as mailbox-sent',
      from: 'Mailbox <mailbox@example.com>',
      labels: ['SENT'],
      headers: [
        { name: 'Sender', value: 'calendar-notification@evil.example' },
        {
          name: 'Subject',
          value:
            '予約が完了しました: Weekly sync (Booker Name) - 2026/12/22 (火) 17:00 ～ 18:00 (JST) (Mailbox Owner)',
        },
      ],
      expected: true,
    },
    {
      name: 'treats a non-SENT booking confirmation as incoming',
      from: 'Mailbox <mailbox@example.com>',
      labels: ['INBOX'],
      headers: [
        { name: 'Sender', value: 'calendar-notification@google.com' },
        {
          name: 'Subject',
          value:
            '予約が完了しました: Weekly sync (Booker Name) - 2026/12/22 (火) 17:00 ～ 18:00 (JST) (Mailbox Owner)',
        },
      ],
      expected: false,
    },
    {
      name: 'treats SENT quoted Calendar booking confirmation as incoming',
      from: 'Mailbox <mailbox@example.com>',
      labels: ['SENT', 'INBOX'],
      headers: [
        {
          name: 'Sender',
          value: 'Google Calendar <calendar-notification@google.com>',
        },
        {
          name: 'Subject',
          value:
            '予約が完了しました: Weekly sync (Booker Name) - 2026/12/22 (火) 17:00 ～ 18:00 (JST) (Mailbox Owner)',
        },
      ],
      expected: false,
    },
    {
      name: 'treats SENT uppercase bare Calendar cancellation as incoming',
      from: 'Mailbox <mailbox@example.com>',
      labels: ['SENT', 'INBOX'],
      headers: [
        { name: 'sEnDeR', value: 'CALENDAR-NOTIFICATION@GOOGLE.COM' },
        {
          name: 'Subject',
          value:
            '予約をキャンセルしました: Weekly sync (Booker Name) - 2026/12/22 (火) 17:00 ～ 18:00 (JST) (Mailbox Owner)',
        },
      ],
      expected: false,
    },
  ] satisfies {
    name: string;
    from?: string;
    labels: string[];
    headers: { name: string; value: string }[];
    expected: boolean;
  }[];
  it.each(sentByMailboxCases)(
    '$name',
    ({ from = 'Mailbox <mailbox@example.com>', labels, headers, expected }) => {
      const result = gmailMessageToInboundMessage({
        id: 'classification',
        threadId: 'thread-classification',
        internalDate: '1734048000000',
        labelIds: labels,
        payload: {
          headers: [{ name: 'From', value: from }, ...headers],
        },
      });

      expect(result.isSentByMailbox).toBe(expected);
    },
  );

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

  it.each([
    {
      name: 'sets the bulk sender marker for a non-Google-Group unsubscribe header',
      headers: [{ name: 'List-Unsubscribe', value: '<https://example.com/u>' }],
      parts: undefined,
      expected: true,
    },
    {
      name: 'matches the unsubscribe header name case-insensitively',
      headers: [
        { name: 'list-unsubscribe', value: '<mailto:leave@example.com>' },
      ],
      parts: undefined,
      expected: true,
    },
    {
      name: 'does not mark a relayed Google Group unsubscribe header',
      headers: [
        {
          name: 'List-Unsubscribe',
          value: '<mailto:googlegroups-manage+leave@googlegroups.com>',
        },
      ],
      parts: undefined,
      expected: undefined,
    },
    {
      name: 'does not inspect part headers for the marker',
      headers: [],
      parts: [
        {
          mimeType: 'text/plain',
          headers: [
            { name: 'List-Unsubscribe', value: '<https://example.com/u>' },
          ],
        },
      ],
      expected: undefined,
    },
  ])('$name', ({ headers, parts, expected }) => {
    const result = gmailMessageToInboundMessage({
      id: 'unsubscribe-marker',
      threadId: 'thread-unsubscribe-marker',
      internalDate: '1734048000000',
      payload: { headers, parts },
    });

    expect(result.hasSenderUnsubscribeHeader).toBe(expected);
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
    const REPETITIONS = 50;
    const elapsedFor = (size: number): number => {
      const body = '<'.repeat(size);
      const message: GmailMessageResource = {
        id: `html-scale-${size}`,
        threadId: `thread-html-scale-${size}`,
        internalDate: '1734048000000',
        payload: {
          mimeType: 'text/html',
          body: { data: Buffer.from(body).toString('base64url') },
        },
      };
      const startedAt = process.threadCpuUsage();
      for (let repetition = 0; repetition < REPETITIONS; repetition += 1) {
        gmailMessageToInboundMessage(message);
      }
      const elapsed = process.threadCpuUsage(startedAt);
      return (elapsed.user + elapsed.system) / 1000;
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

  it.each([
    [
      'double-quoted DM link',
      'href="https://chat.google.com/dm/AAAAexample1/msg1"',
      'spaces/AAAAexample1',
    ],
    [
      'single-quoted room link',
      "href='https://chat.google.com/room/BBBBexample2/msg2'",
      'spaces/BBBBexample2',
    ],
    [
      'unquoted DM link',
      'href=https://chat.google.com/dm/CCCCexample3/msg3?cls=12&amp;cet=2',
      'spaces/CCCCexample3',
    ],
  ])('derives the Chat space from a %s', (_name, anchor, expectedSpaceName) => {
    const result = gmailMessageToInboundMessage({
      id: 'msg-chat-notification-1',
      threadId: 'thread-chat-notification-1',
      internalDate: '1734048000000',
      labelIds: ['INBOX'],
      payload: {
        headers: [
          {
            name: 'From',
            value: 'Taro Example (via Google Chat) <chat-noreply@google.com>',
          },
          { name: 'Subject', value: 'Chat notification' },
        ],
        mimeType: 'multipart/alternative',
        parts: [
          {
            mimeType: 'text/plain',
            body: {
              data: Buffer.from('old message\r\nnew message').toString(
                'base64url',
              ),
            },
          },
          {
            mimeType: 'text/html',
            body: {
              data: Buffer.from(`<a ${anchor}>Chat link</a>`).toString(
                'base64url',
              ),
            },
          },
        ],
      },
    });

    expect(result).toEqual(
      expect.objectContaining({
        channel: 'gmail',
        conversationId: 'thread-chat-notification-1',
        body: 'old message\r\nnew message',
      }),
    );
    expect(result.chatSpaceName).toBe(expectedSpaceName);
    expect(result.directMessageSpaceName).toBeUndefined();
  });

  it.each([
    {
      name: 'a normal sender',
      from: 'Taro Example <taro@example.com>',
      html: '<a href=https://chat.google.com/dm/AAAAexample1/msg1>Chat</a>',
    },
    {
      name: 'a Chat sender without a Chat link',
      from: 'Taro Example (via Google Chat) <chat-noreply@google.com>',
      html: '<p>Chat notification without a link</p>',
    },
  ])('does not set chatSpaceName for %s', ({ from, html }) => {
    const result = gmailMessageToInboundMessage({
      id: 'msg-without-chat-space',
      threadId: 'thread-without-chat-space',
      internalDate: '1734048000000',
      payload: {
        headers: [{ name: 'From', value: from }],
        mimeType: 'multipart/alternative',
        parts: [
          {
            mimeType: 'text/plain',
            body: { data: Buffer.from('plain body').toString('base64url') },
          },
          {
            mimeType: 'text/html',
            body: { data: Buffer.from(html).toString('base64url') },
          },
        ],
      },
    });

    expect(result.chatSpaceName).toBeUndefined();
    expect(result.conversationId).toBe('thread-without-chat-space');
    expect(result.body).toBe('plain body');
  });

  it('keeps the thread header mapping for a Chat notification', () => {
    const result = gmailMessageToInboundMessageWithThreadHeaders({
      id: 'msg-chat-thread-header',
      threadId: 'thread-chat-thread-header',
      internalDate: '1734048000000',
      payload: {
        headers: [
          { name: 'From', value: 'chat-noreply@google.com' },
          { name: 'In-Reply-To', value: '<previous@example.com>' },
        ],
        mimeType: 'multipart/alternative',
        parts: [
          {
            mimeType: 'text/plain',
            body: { data: Buffer.from('plain body').toString('base64url') },
          },
          {
            mimeType: 'text/html',
            body: {
              data: Buffer.from(
                '<a href="https://chat.google.com/room/DDDDexample4/msg4">Chat</a>',
              ).toString('base64url'),
            },
          },
        ],
      },
    });

    expect(result.threadHeaders).toBe('replyHeader');
    expect(result.chatSpaceName).toBe('spaces/DDDDexample4');
  });
});
