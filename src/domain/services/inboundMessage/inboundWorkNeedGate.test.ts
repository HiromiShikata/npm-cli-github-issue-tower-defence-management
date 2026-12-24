import {
  INBOUND_WORK_NEED_GATE_BASE_SYSTEM_PROMPT,
  INBOUND_WORK_NEED_GATE_BODY_MAX_CHARACTERS,
  buildInboundWorkNeedGateSystemPrompt,
  buildInboundWorkNeedGateUserPrompt,
  parseInboundWorkNeedGateReply,
} from './inboundWorkNeedGate';

describe('inbound work-need gate prompt builders', () => {
  it('builds the exact system prompt', () => {
    const duties = 'Duty text';
    expect(buildInboundWorkNeedGateSystemPrompt(duties)).toBe(
      `${INBOUND_WORK_NEED_GATE_BASE_SYSTEM_PROMPT}\n\n会社の仕事の一覧（スキル名: 読み込む条件）: \n${duties}`,
    );
  });

  it.each([
    {
      name: 'replaces each placeholder',
      template: 'From {sender}; subject {subject}; body {body}',
      message: {
        sender: 'sender@example.com',
        subject: 'Sample subject',
        body: 'Sample body',
      },
      expected:
        'From sender@example.com; subject Sample subject; body Sample body',
    },
    {
      name: 'replaces placeholders in one pass',
      template: '{sender} / {subject} / {body}',
      message: {
        sender: '{subject}',
        subject: 'Sample subject',
        body: '{sender}',
      },
      expected: '{subject} / Sample subject / {sender}',
    },
  ])('$name', ({ template, message, expected }) => {
    expect(buildInboundWorkNeedGateUserPrompt(template, message)).toBe(
      expected,
    );
  });

  it('truncates the body at 2000 Unicode code points', () => {
    const body = 'a'.repeat(2001);
    expect(
      buildInboundWorkNeedGateUserPrompt('{body}', {
        sender: 'sender@example.com',
        subject: 'Sample subject',
        body,
      }),
    ).toBe('a'.repeat(INBOUND_WORK_NEED_GATE_BODY_MAX_CHARACTERS));
  });

  it('keeps a surrogate pair whole at the body boundary', () => {
    const body = 'a'.repeat(1999) + '😀' + 'b';
    const prompt = buildInboundWorkNeedGateUserPrompt('{body}', {
      sender: 'sender@example.com',
      subject: 'Sample subject',
      body,
    });
    expect([...prompt]).toEqual([...('a'.repeat(1999) + '😀')]);
  });
});

describe('parseInboundWorkNeedGateReply', () => {
  it.each([
    {
      name: 'accepts a valid object',
      text: '{"workNeeded":true,"duty":"Duty","reason":"Reason"}',
      expected: { workNeeded: true, duty: 'Duty', reason: 'Reason' },
    },
    {
      name: 'accepts a valid object with extra keys',
      text: '{"workNeeded":false,"duty":"Duty","reason":"Reason","extra":1}',
      expected: { workNeeded: false, duty: 'Duty', reason: 'Reason' },
    },
  ])('$name', ({ text, expected }) => {
    expect(parseInboundWorkNeedGateReply(text)).toEqual({
      ok: true,
      judgement: expected,
    });
  });

  it.each([
    { name: 'rejects non-JSON', text: 'not json' },
    { name: 'rejects an array', text: '[]' },
    {
      name: 'rejects missing workNeeded',
      text: '{"duty":"Duty","reason":"Reason"}',
    },
    {
      name: 'rejects non-boolean workNeeded',
      text: '{"workNeeded":"yes","duty":"Duty","reason":"Reason"}',
    },
    {
      name: 'rejects missing duty',
      text: '{"workNeeded":true,"reason":"Reason"}',
    },
    {
      name: 'rejects missing reason',
      text: '{"workNeeded":true,"duty":"Duty"}',
    },
    {
      name: 'rejects code-fenced JSON',
      text: '```json\n{"workNeeded":true,"duty":"Duty","reason":"Reason"}\n```',
    },
  ])('$name', ({ text }) => {
    expect(parseInboundWorkNeedGateReply(text).ok).toBe(false);
  });
});
