import type { InboundMessage } from '../../entities/inboundMessage/InboundMessage';
import {
  inboundMessageKeyOf,
  inboundNewTaskBodyOf,
  inboundNewTaskTitleOf,
  inboundTaskBodyPartsOf,
  inboundTaskCommentBodyOf,
  isInboundNewTaskBodyOf,
} from './inboundTaskComment';

const message: InboundMessage = {
  messageId: 'm1',
  channel: 'chat',
  conversationId: 'spaces/x/threads/y',
  senderAddress: 'sender@example.com',
  senderDisplayName: null,
  sentAtIso: '2026-12-13T00:00:00Z',
  subject: 'Subject line',
  body: 'b'.repeat(550),
  labelIds: [],
  isSentByMailbox: false,
};

describe('inboundMessageKeyOf', () => {
  it('combines the channel and the provider message id', () => {
    expect(inboundMessageKeyOf(message)).toBe('chat:m1');
  });
});

describe('inboundTaskCommentBodyOf', () => {
  it('carries the sender, the time, the conversation id and the whole body', () => {
    const body = inboundTaskCommentBodyOf(message);
    expect(body).toContain('Sender: sender@example.com');
    expect(body).toContain('Sent at (UTC): 2026-12-13T00:00:00Z');
    expect(body).toContain('Conversation id: spaces/x/threads/y');
    expect(body.endsWith('b'.repeat(550))).toBe(true);
    expect(body).toContain('b'.repeat(550));
  });

  it.each(['x'.repeat(80000), 'あ'.repeat(50000)])(
    'keeps a %d-character body whole without a truncation marker',
    (body) => {
      const result = inboundTaskCommentBodyOf({ ...message, body });

      expect(result).toContain(body);
      expect(result).not.toContain('[truncated');
    },
  );

  it.each([
    {
      name: 'short body is one part',
      body: 'short body',
      expectedPartCount: 1,
    },
    {
      name: 'headered body is split into three parts with repeated headers',
      body: [
        'Sender: sender@example.com',
        'Sent at (UTC): 2026-12-13T00:00:00Z',
        'Channel: chat',
        'Conversation id: spaces/x/threads/y',
        'Subject: Subject line',
        '',
        'x'.repeat(150000),
      ].join('\n'),
      expectedPartCount: 3,
    },
    {
      name: 'emoji body splits without lone surrogates at boundaries',
      body: '😀'.repeat(40000),
      expectedPartCount: undefined,
    },
  ])('$name', ({ body, expectedPartCount }) => {
    const parts: string[] = inboundTaskBodyPartsOf(body);
    const header = body.startsWith('Sender: ')
      ? body.slice(0, body.indexOf('\n\n') + 2)
      : '';
    const reassembled = parts
      .map((part, index) =>
        index > 0 && header !== '' ? part.slice(header.length) : part,
      )
      .join('');

    if (expectedPartCount !== undefined)
      expect(parts).toHaveLength(expectedPartCount);
    expect(parts.every((part) => part.length <= 65536)).toBe(true);
    expect(reassembled).toBe(body);
    expect(
      parts.every(
        (part) =>
          !/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(
            part,
          ),
      ),
    ).toBe(true);
    if (header !== '')
      expect(parts.slice(1).every((part) => part.startsWith(header))).toBe(
        true,
      );
  });
});

describe('inboundNewTaskTitleOf', () => {
  it.each([
    {
      name: 'short title is kept whole',
      subject: 'Hi',
      senderDisplayName: 'Sender Name',
      expected: 'Sender Name: Hi',
    },
    {
      name: 'long title is cut to 200 characters',
      subject: 'x'.repeat(300),
      senderDisplayName: null,
      expected: `sender@example.com: ${'x'.repeat(300)}`.slice(0, 200),
    },
    {
      name: 'uses normalized body as a forty-code-point subject fallback',
      subject: '  ',
      body: '  こんにちは\n\n世界  ',
      senderDisplayName: null,
      expected: 'sender@example.com: こんにちは 世界',
    },
    {
      name: 'limits titles by Unicode code points without splitting a surrogate pair',
      subject: '  ',
      body: '😀'.repeat(100),
      senderDisplayName: 'Display Name',
      expected: `Display Name: ${'😀'.repeat(40)}`,
    },
  ])('$name', ({ subject, body, senderDisplayName, expected }) => {
    expect(
      inboundNewTaskTitleOf({
        ...message,
        subject,
        body: body ?? message.body,
        senderDisplayName,
      }),
    ).toBe(expected);
  });

  it('keeps the conversation id line in the new-task body', () => {
    expect(inboundNewTaskBodyOf(message)).toContain(
      'Conversation id: spaces/x/threads/y',
    );
  });

  it('keeps the whole body in the new-task body', () => {
    expect(inboundNewTaskBodyOf(message)).toContain('b'.repeat(550));
  });

  it.each(['x'.repeat(80000), 'あ'.repeat(50000)])(
    'keeps a %d-character new-task body whole without a truncation marker',
    (body) => {
      const result = inboundNewTaskBodyOf({ ...message, body });

      expect(result).toContain(body);
      expect(result).not.toContain('[truncated');
    },
  );
});

describe('isInboundNewTaskBodyOf', () => {
  const creationLine = inboundNewTaskBodyOf(message).split('\n', 1)[0];

  it.each([
    {
      name: 'accepts a created task body for this message',
      body: inboundNewTaskBodyOf(message),
      expected: true,
    },
    {
      name: 'accepts a creation line after other content',
      body: `Goal: preserve the owner-written goal\n\n${creationLine}  \n\n${inboundTaskCommentBodyOf(message)}`,
      expected: true,
    },
    {
      name: 'rejects a creation line that is part of a longer line',
      body: inboundNewTaskBodyOf(message).replace(
        creationLine,
        `${creationLine} with extra fictional words`,
      ),
      expected: false,
    },
    {
      name: 'rejects a creation line paired with a different message header',
      body: `${creationLine}\n\n${inboundTaskCommentBodyOf({
        ...message,
        conversationId: 'spaces/other/threads/other',
      })}`,
      expected: false,
    },
    {
      name: 'rejects a comment-style body that includes this message header',
      body: inboundTaskCommentBodyOf(message),
      expected: false,
    },
    {
      name: 'rejects a created task body for a different message',
      body: inboundNewTaskBodyOf({
        ...message,
        conversationId: 'spaces/other/threads/other',
      }),
      expected: false,
    },
    {
      name: 'rejects a prefixed body without this message header',
      body: 'Created from an inbound message by the inbound message ingest.\n\nunrelated fictional body',
      expected: false,
    },
  ])('$name', ({ body, expected }) => {
    expect(isInboundNewTaskBodyOf(body, message)).toBe(expected);
  });
});
