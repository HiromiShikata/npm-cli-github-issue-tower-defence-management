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
      expected: 'Inbound message from sender@example.com: Hi',
    },
    {
      name: 'long title is cut to 200 characters',
      subject: 'x'.repeat(300),
      expected:
        `Inbound message from sender@example.com: ${'x'.repeat(300)}`.slice(
          0,
          200,
        ),
    },
  ])('$name', ({ subject, expected }) => {
    expect(inboundNewTaskTitleOf({ ...message, subject })).toBe(expected);
  });
});
