import type { InboundMessage } from '../../entities/inboundMessage/InboundMessage';
import {
  inboundMessageKeyOf,
  inboundNewTaskTitleOf,
  inboundTaskCommentBodyOf,
  INBOUND_COMMENT_EXCERPT_MAX_CHARACTERS,
} from './inboundTaskComment';

const message: InboundMessage = {
  messageId: 'm1',
  channel: 'chat',
  conversationId: 'spaces/x/threads/y',
  senderAddress: 'sender@example.com',
  senderDisplayName: null,
  sentAtIso: '2026-12-13T00:00:00Z',
  subject: 'Subject line',
  body: 'b'.repeat(INBOUND_COMMENT_EXCERPT_MAX_CHARACTERS + 50),
  labelIds: [],
  isSentByMailbox: false,
};

describe('inboundMessageKeyOf', () => {
  it('combines the channel and the provider message id', () => {
    expect(inboundMessageKeyOf(message)).toBe('chat:m1');
  });
});

describe('inboundTaskCommentBodyOf', () => {
  it('carries the sender, the time, the conversation id and a bounded excerpt', () => {
    const body = inboundTaskCommentBodyOf(message);
    expect(body).toContain('Sender: sender@example.com');
    expect(body).toContain('Sent at (UTC): 2026-12-13T00:00:00Z');
    expect(body).toContain('Conversation id: spaces/x/threads/y');
    expect(
      body.endsWith('b'.repeat(INBOUND_COMMENT_EXCERPT_MAX_CHARACTERS)),
    ).toBe(true);
    expect(body).not.toContain(
      'b'.repeat(INBOUND_COMMENT_EXCERPT_MAX_CHARACTERS + 1),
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
    expect(inboundTaskCommentBodyOf(message)).toContain(
      'Conversation id: spaces/x/threads/y',
    );
  });
});
