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
    const body = 'BODY-START ' + 'x'.repeat(70000) + ' BODY-END';
    const oversizedMessage = { ...message, body };
    const result = inboundTaskCommentBodyOf(oversizedMessage);
    const prefixEnd = result.indexOf('\n\n') + 2;
    const markerLine = result.match(/\[truncated: (\d+) characters omitted\]/g);
    const markerIndex = result.indexOf(markerLine?.[0] ?? '');
    const keptBeginning = result.slice(prefixEnd, markerIndex - 1);
    const keptEnd = result.slice(
      markerIndex + (markerLine?.[0].length ?? 0) + 1,
    );
    const omission = Number(markerLine?.[0].match(/\d+/)?.[0]);

    expect(result.length).toBeLessThanOrEqual(65536);
    expect(Buffer.byteLength(result, 'utf8')).toBeLessThanOrEqual(120000);
    expect(markerLine).toHaveLength(1);
    expect(result.slice(prefixEnd)).toMatch(/^BODY-START /);
    expect(result.endsWith(' BODY-END')).toBe(true);
    expect(omission).toBe(
      body.length - (keptBeginning.length + keptEnd.length),
    );
    expect(keptBeginning.length).toBeGreaterThanOrEqual(
      (keptBeginning.length + keptEnd.length) * 0.4,
    );
    expect(keptEnd.length).toBeGreaterThanOrEqual(
      (keptBeginning.length + keptEnd.length) * 0.4,
    );
  });

  it.each([
    {
      name: 'truncates Japanese text to the character and byte limits',
      body: 'BODY-START ' + 'あ'.repeat(50000) + ' BODY-END',
      startToken: 'BODY-START ',
      endToken: ' BODY-END',
    },
    {
      name: 'truncates emoji without splitting surrogate pairs',
      body: 'BODY-START ' + '😀'.repeat(40000) + ' BODY-END',
      startToken: 'BODY-START ',
      endToken: ' BODY-END',
    },
  ])('$name', ({ body, startToken, endToken }) => {
    const result = inboundTaskCommentBodyOf({ ...message, body });
    const prefixEnd = result.indexOf('\n\n') + 2;
    const markerLine = result.match(/\[truncated: (\d+) characters omitted\]/g);
    const markerIndex = result.indexOf(markerLine?.[0] ?? '');
    const keptBeginning = result.slice(prefixEnd, markerIndex - 1);
    const keptEnd = result.slice(
      markerIndex + (markerLine?.[0].length ?? 0) + 1,
    );
    const omission = Number(markerLine?.[0].match(/\d+/)?.[0]);

    expect(Buffer.byteLength(result, 'utf8')).toBeLessThanOrEqual(120000);
    expect(result.length).toBeLessThanOrEqual(65536);
    expect(markerLine).toHaveLength(1);
    expect(result.slice(prefixEnd)).toMatch(new RegExp(`^${startToken}`));
    expect(result.endsWith(endToken)).toBe(true);
    expect(omission).toBe(
      body.length - (keptBeginning.length + keptEnd.length),
    );
    expect(keptBeginning.length).toBeGreaterThanOrEqual(
      (keptBeginning.length + keptEnd.length) * 0.4,
    );
    expect(keptEnd.length).toBeGreaterThanOrEqual(
      (keptBeginning.length + keptEnd.length) * 0.4,
    );
    expect(result).not.toMatch(
      /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/,
    );
  });

  it('keeps the newest Chat-notification lines in an oversized body', () => {
    const ending =
      '\nNEWEST MESSAGE: please record this receipt\nReplies to this email are not supported.';
    const body = 'x'.repeat(80000 - ending.length) + ending;

    const result = inboundTaskCommentBodyOf({ ...message, body });

    expect(result).toContain('NEWEST MESSAGE: please record this receipt');
    expect(result).toContain('Replies to this email are not supported.');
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
    const body = 'BODY-START ' + 'あ'.repeat(50000) + ' BODY-END';
    const result = inboundNewTaskBodyOf({
      ...message,
      body,
    });
    const firstBlankLineEnd = result.indexOf('\n\n') + 2;
    const prefixEnd = result.indexOf('\n\n', firstBlankLineEnd) + 2;
    const markerLine = result.match(/\[truncated: (\d+) characters omitted\]/g);
    const markerIndex = result.indexOf(markerLine?.[0] ?? '');
    const keptBeginning = result.slice(prefixEnd, markerIndex - 1);
    const keptEnd = result.slice(
      markerIndex + (markerLine?.[0].length ?? 0) + 1,
    );
    const omission = Number(markerLine?.[0].match(/\d+/)?.[0]);

    expect(Buffer.byteLength(result, 'utf8')).toBeLessThanOrEqual(120000);
    expect(result.length).toBeLessThanOrEqual(65536);
    expect(markerLine).toHaveLength(1);
    expect(result.slice(prefixEnd)).toMatch(/^BODY-START /);
    expect(result.endsWith(' BODY-END')).toBe(true);
    expect(omission).toBe(
      body.length - (keptBeginning.length + keptEnd.length),
    );
    expect(keptBeginning.length).toBeGreaterThanOrEqual(
      (keptBeginning.length + keptEnd.length) * 0.4,
    );
    expect(keptEnd.length).toBeGreaterThanOrEqual(
      (keptBeginning.length + keptEnd.length) * 0.4,
    );
    expect(result).not.toMatch(
      /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/,
    );
  });
});
