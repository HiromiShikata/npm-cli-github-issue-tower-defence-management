import type { InboundMessage } from '../../entities/inboundMessage/InboundMessage';
import {
  inboundMessageKeyOf,
  inboundNewTaskBodyOf,
  inboundNewTaskTitleOf,
  inboundTaskCommentBodyOf,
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

  it('truncates an oversized body with an omission marker', () => {
    const oversizedMessage = { ...message, body: 'x'.repeat(70000) };
    const result = inboundTaskCommentBodyOf(oversizedMessage);
    const headerEnd = result.indexOf('\n\n');
    const bodyPart = result.slice(headerEnd + 2);
    const markerMatch = bodyPart.match(
      /\n\[truncated: (\d+) characters omitted\]$/,
    );
    const keptBody = bodyPart.slice(0, markerMatch?.index ?? 0);
    const keptXCount = (keptBody.match(/x/g) ?? []).length;
    const omission = Number(markerMatch?.[1] ?? NaN);

    expect(result.length).toBeLessThanOrEqual(65536);
    expect(markerMatch).not.toBeNull();
    expect(omission).toBeGreaterThan(0);
    expect(omission).toBe(70000 - keptXCount);
    expect(keptXCount).toBeGreaterThan(60000);
  });

  it.each([
    {
      name: 'truncates Japanese text to the character and byte limits',
      body: 'あ'.repeat(50000),
      keptCharacter: 'あ',
      expectedOmittedUnits: 50000,
    },
    {
      name: 'truncates emoji without splitting surrogate pairs',
      body: '😀'.repeat(40000),
      keptCharacter: '😀',
      expectedOmittedUnits: 80000,
    },
  ])('$name', ({ body, keptCharacter, expectedOmittedUnits }) => {
    const result = inboundTaskCommentBodyOf({ ...message, body });
    const markerMatch = result.match(
      /\n\[truncated: (\d+) characters omitted\]$/,
    );
    const bodyPart = result.slice(result.indexOf('\n\n') + 2);
    const keptBody = bodyPart.slice(0, markerMatch?.index ?? 0);
    const keptCount =
      keptCharacter === '😀'
        ? (keptBody.match(/😀/g) ?? []).length
        : (keptBody.match(/あ/g) ?? []).length;

    expect(Buffer.byteLength(result, 'utf8')).toBeLessThanOrEqual(120000);
    expect(result.length).toBeLessThanOrEqual(65536);
    expect(markerMatch).not.toBeNull();
    expect(Number(markerMatch?.[1])).toBe(
      expectedOmittedUnits -
        (keptCharacter === '😀' ? keptCount * 2 : keptCount),
    );
    if (keptCharacter === 'あ') {
      expect(keptCount).toBeGreaterThan(39000);
    } else {
      expect(result).not.toMatch(
        /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/,
      );
    }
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

  it('truncates Japanese text within both new-task body limits', () => {
    const result = inboundNewTaskBodyOf({
      ...message,
      body: 'あ'.repeat(50000),
    });

    expect(Buffer.byteLength(result, 'utf8')).toBeLessThanOrEqual(120000);
    expect(result.length).toBeLessThanOrEqual(65536);
    expect(result).toMatch(/\n\[truncated: (\d+) characters omitted\]$/);
  });
});
