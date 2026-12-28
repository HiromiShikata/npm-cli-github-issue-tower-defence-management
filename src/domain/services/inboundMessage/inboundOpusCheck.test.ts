import {
  buildInboundOpusCheckPrompt,
  packInboundOpusCheckBatches,
  parseInboundOpusCheckOutput,
  inboundRuleFixTaskBodyOf,
  inboundRuleFixTaskTitleOf,
  isInboundRuleFixTaskTitle,
} from './inboundOpusCheck';
import type { InboundTriageRecord } from '../../entities/inboundMessage/InboundTriageRecord';
import { INBOUND_TRIAGE_PROMPT_MAX_BYTES } from './inboundTriage';

const record = (id: string): InboundTriageRecord => ({
  recordedAtIso: '2026-12-13T00:00:00.000Z',
  category: 'action',
  issueUrl: 'https://github.com/example-org/example-tasks/issues/1',
  message: {
    messageId: id,
    channel: 'slack',
    conversationId: 'C1',
    senderAddress: 'slack:U1',
    sentAtIso: '2026-12-13T00:00:00.000Z',
    subject: 'subject',
    body: 'body',
    labelIds: [],
    isSentByMailbox: false,
    senderDisplayName: null,
  },
});
const recordWithBody = (id: string, body: string): InboundTriageRecord => ({
  ...record(id),
  message: { ...record(id).message, body },
});
const createdRecord = (id: string): InboundTriageRecord => ({
  ...record(id),
  issueCreatedByTriage: true,
});
const promptBytesFor = (item: InboundTriageRecord): number =>
  new TextEncoder().encode(
    buildInboundOpusCheckPrompt({
      rulesText: 'r',
      criteriaText: 'c',
      records: [item],
    }),
  ).length;
const messageIdsIn = (batches: InboundTriageRecord[][]): string[] =>
  batches.flat().map((item) => item.message.messageId);
const documentedErrorExample =
  '{"messageId":"m1","correctCategory":"action","correctIssueUrl":"https://github.com/example-org/example-tasks/issues/1","reason":"wrong"}';
describe('inbound Opus check', () => {
  it.each([
    {
      name: 'legacy record',
      item: record('legacy'),
      expected:
        'You verify inbound message triage.\nRules:\nRULES\nCriteria:\nCRITERIA\nFor each record:\nmessageId: legacy\nchannel: slack\nsender: slack:U1\nsentAt: 2026-12-13T00:00:00.000Z\nsubject: subject\nbody: body\nHaiku category: action\nlinked issue: https://github.com/example-org/example-tasks/issues/1\nOutput only JSON, no prose, no code fence, as a JSON array shaped as:\n[{"messageId":"<id>","correctCategory":"action|record|ignore","correctIssueUrl":"https://github.com/<owner>/<repo>/issues/<n>","reason":"<non-empty explanation>"}]\nEach error item must be an object with exactly the four keys messageId, correctCategory, correctIssueUrl, reason\nmessageId must be one of the messageId values listed above\ncorrectCategory: one of action | record | ignore\ncorrectIssueUrl: null or a GitHub issue URL https://github.com/<owner>/<repo>/issues/<n>\ncorrectCategory record with correctIssueUrl null means a notice that needs nothing and has no destination; correctCategory action with correctIssueUrl null means a new task is needed.\nExample: [{"messageId":"m1","correctCategory":"action","correctIssueUrl":"https://github.com/example-org/example-tasks/issues/1","reason":"wrong"}]\nIf there are no errors, output [] only.',
    },
    {
      name: 'non-created record',
      item: {
        ...record('non-created'),
        category: 'record' as const,
        issueUrl: null,
      },
      expected:
        'You verify inbound message triage.\nRules:\nRULES\nCriteria:\nCRITERIA\nFor each record:\nmessageId: non-created\nchannel: slack\nsender: slack:U1\nsentAt: 2026-12-13T00:00:00.000Z\nsubject: subject\nbody: body\nHaiku category: record\nlinked issue: none\nOutput only JSON, no prose, no code fence, as a JSON array shaped as:\n[{"messageId":"<id>","correctCategory":"action|record|ignore","correctIssueUrl":"https://github.com/<owner>/<repo>/issues/<n>","reason":"<non-empty explanation>"}]\nEach error item must be an object with exactly the four keys messageId, correctCategory, correctIssueUrl, reason\nmessageId must be one of the messageId values listed above\ncorrectCategory: one of action | record | ignore\ncorrectIssueUrl: null or a GitHub issue URL https://github.com/<owner>/<repo>/issues/<n>\ncorrectCategory record with correctIssueUrl null means a notice that needs nothing and has no destination; correctCategory action with correctIssueUrl null means a new task is needed.\nExample: [{"messageId":"m1","correctCategory":"action","correctIssueUrl":"https://github.com/example-org/example-tasks/issues/1","reason":"wrong"}]\nIf there are no errors, output [] only.',
    },
  ])(
    'keeps the current prompt byte-for-byte for a $name',
    ({ item, expected }) => {
      expect(
        buildInboundOpusCheckPrompt({
          rulesText: 'RULES',
          criteriaText: 'CRITERIA',
          records: [item],
        }),
      ).toBe(expected);
    },
  );

  it('annotates an issue created by the Haiku action triage', () => {
    expect(
      buildInboundOpusCheckPrompt({
        rulesText: 'RULES',
        criteriaText: 'CRITERIA',
        records: [createdRecord('created')],
      }),
    ).toContain(
      'linked issue: https://github.com/example-org/example-tasks/issues/1 (created by the Haiku action triage of this message; it did not exist when this message was triaged, so it is not a candidate task)',
    );
  });

  it('puts rules, criteria, all record fields, and JSON-only instruction in the prompt', () => {
    const prompt = buildInboundOpusCheckPrompt({
      rulesText: 'RULES',
      criteriaText: 'CRITERIA',
      records: [record('m1')],
    });
    for (const text of [
      'RULES',
      'CRITERIA',
      'm1',
      'slack',
      'slack:U1',
      'subject',
      'body',
      'action',
      'https://github.com/example-org/example-tasks/issues/1',
      'JSON array',
    ])
      expect(prompt).toContain(text);
  });
  it('states the required error schema and JSON-only output rules in the prompt', () => {
    const prompt = buildInboundOpusCheckPrompt({
      rulesText: 'RULES',
      criteriaText: 'CRITERIA',
      records: [record('m1')],
    });
    expect(prompt).toMatch(
      /each error item must be an object with exactly the four keys messageId, correctCategory, correctIssueUrl, reason/i,
    );
    expect(prompt).toContain(documentedErrorExample);
    expect(prompt).toMatch(
      /correctCategory(?: must be|: one of)\s*(?:action\s*\|\s*record\s*\|\s*ignore|action,?\s*record,?\s*ignore)/i,
    );
    expect(prompt).toMatch(
      /correctIssueUrl(?: must be|:)?[^.\n]*(?:null|https:\/\/github\.com\/<owner>\/<repo>\/issues\/<n>)/i,
    );
    expect(prompt).toMatch(/no errors[^.\n]*\[\]/i);
    expect(prompt).toMatch(/only JSON[^.\n]*no prose[^.\n]*no code fence/i);
  });
  it('states that error message IDs must come from the listed records', () => {
    const prompt = buildInboundOpusCheckPrompt({
      rulesText: 'RULES',
      criteriaText: 'CRITERIA',
      records: [record('m1'), record('m2')],
    });
    expect(prompt).toContain(
      'messageId must be one of the messageId values listed above',
    );
  });
  it('accepts an item shaped exactly as the documented schema example', () => {
    expect(
      parseInboundOpusCheckOutput(
        `[${documentedErrorExample}]`,
        new Set(['m1']),
      ),
    ).toEqual([
      {
        messageId: 'm1',
        correctCategory: 'action',
        correctIssueUrl:
          'https://github.com/example-org/example-tasks/issues/1',
        reason: 'wrong',
      },
    ]);
  });
  it('packs greedily, handles empty input, and isolates an oversized single record', () => {
    expect(
      packInboundOpusCheckBatches({
        rulesText: 'r',
        criteriaText: 'c',
        records: [],
      }),
    ).toEqual([]);
    expect(
      packInboundOpusCheckBatches({
        rulesText: 'r',
        criteriaText: 'c',
        records: [record('m1'), record('m2')],
      }),
    ).toEqual([[record('m1'), record('m2')]]);
    const records = [
      record('small-1'),
      recordWithBody('oversized', 'x'.repeat(120000)),
      record('small-2'),
    ];
    const batches = packInboundOpusCheckBatches({
      rulesText: '',
      criteriaText: '',
      records,
    });
    expect(messageIdsIn(batches)).toEqual(
      records.map((item) => item.message.messageId),
    );
    expect(
      batches.find((batch) => batch[0]?.message.messageId === 'oversized'),
    ).toEqual([records[1]]);
  });
  it('keeps an oversized record between other records in its own batch', () => {
    const records = [
      record('small-1'),
      recordWithBody('oversized', 'x'.repeat(INBOUND_TRIAGE_PROMPT_MAX_BYTES)),
      record('small-2'),
      record('small-3'),
    ];
    const batches = packInboundOpusCheckBatches({
      rulesText: 'r',
      criteriaText: 'c',
      records,
    });

    expect(messageIdsIn(batches)).toEqual(
      records.map((item) => item.message.messageId),
    );
    expect(
      batches.find((batch) => batch[0]?.message.messageId === 'oversized'),
    ).toEqual([records[1]]);
  });
  it('keeps an oversized first record in its own batch', () => {
    const records = [
      recordWithBody(
        'oversized-first',
        'x'.repeat(INBOUND_TRIAGE_PROMPT_MAX_BYTES),
      ),
      record('small-1'),
      record('small-2'),
    ];
    const batches = packInboundOpusCheckBatches({
      rulesText: 'r',
      criteriaText: 'c',
      records,
    });

    expect(messageIdsIn(batches)).toEqual(
      records.map((item) => item.message.messageId),
    );
    expect(batches[0]).toEqual([records[0]]);
  });
  it('keeps a record whose prompt is exactly at the byte limit', () => {
    let body = 'x'.repeat(INBOUND_TRIAGE_PROMPT_MAX_BYTES);
    let item = recordWithBody('at-limit', body);
    while (promptBytesFor(item) > INBOUND_TRIAGE_PROMPT_MAX_BYTES) {
      body = body.slice(0, -1);
      item = recordWithBody('at-limit', body);
    }
    while (promptBytesFor(item) < INBOUND_TRIAGE_PROMPT_MAX_BYTES) {
      body += 'x';
      item = recordWithBody('at-limit', body);
    }
    if (promptBytesFor(item) > INBOUND_TRIAGE_PROMPT_MAX_BYTES) {
      body = body.slice(0, -1);
      item = recordWithBody('at-limit', body);
    }
    expect(promptBytesFor(item)).toBe(INBOUND_TRIAGE_PROMPT_MAX_BYTES);
    const records = [record('small-1'), item, record('small-2')];
    const batches = packInboundOpusCheckBatches({
      rulesText: 'r',
      criteriaText: 'c',
      records,
    });

    expect(messageIdsIn(batches)).toEqual(
      records.map((record) => record.message.messageId),
    );
  });
  it('strictly parses only the exact schema and known IDs', () => {
    expect(parseInboundOpusCheckOutput('[]', new Set())).toEqual([]);
    const valid =
      '[{"messageId":"m1","correctCategory":"action","correctIssueUrl":"https://github.com/example-org/example-tasks/issues/1","reason":"wrong"}]';
    expect(
      parseInboundOpusCheckOutput(valid, new Set(['m1']))[0].messageId,
    ).toBe('m1');
    const invalid = [
      '{}',
      '{"messageId":"m2","correctCategory":"action","correctIssueUrl":null,"reason":"x"}',
      '{"messageId":"m1","correctCategory":"other","correctIssueUrl":null,"reason":"x"}',
      '{"messageId":"m1","correctCategory":"action","correctIssueUrl":"bad","reason":"x"}',
      '{"messageId":"m1","correctCategory":"action","correctIssueUrl":null,"reason":""}',
      '```json[]```',
      '{"errors":[]}',
    ];
    for (const raw of invalid)
      expect(() => parseInboundOpusCheckOutput(raw, new Set(['m1']))).toThrow();
  });
  it('identifies a rule-fix task title with or without an appended suffix', () => {
    const generatedTitle = inboundRuleFixTaskTitleOf(
      '2026-12-26T07:58:48.000Z',
    );
    const cases: { title: string; expected: boolean }[] = [
      { title: generatedTitle, expected: true },
      {
        title: `${generatedTitle}: 取引先の認証コード`,
        expected: true,
      },
      { title: '判定の基準を直す（2026-12-26）', expected: true },
      { title: '判定の基準を直す', expected: false },
      { title: '判定の基準を直す（2026/12/26）', expected: false },
      { title: '取引先の判定の基準を直す（2026-12-26）', expected: false },
      { title: '判定の基準を直す（2026-12-26', expected: false },
      { title: 'Synthetic notice', expected: false },
      { title: '', expected: false },
    ];
    for (const { title, expected } of cases)
      expect({ title, result: isInboundRuleFixTaskTitle(title) }).toEqual({
        title,
        result: expected,
      });
  });
  it('formats the dated fix task and lists each error', () => {
    expect(inboundRuleFixTaskTitleOf('2026-12-13T23:00:00.000Z')).toBe(
      '判定の基準を直す（2026-12-13）',
    );
    const body = inboundRuleFixTaskBodyOf({
      errors: [
        {
          messageId: 'm1',
          correctCategory: 'record',
          correctIssueUrl: null,
          reason: 'wrong',
        },
      ],
      recordsByMessageId: new Map([['m1', record('m1')]]),
    });
    expect(body).toContain('m1');
    expect(body).toContain('wrong');
  });
});

describe('Opus check null issue URL', () => {
  it('accepts a record correction with a null issue URL', () => {
    expect(
      parseInboundOpusCheckOutput(
        '[{"messageId":"m1","correctCategory":"record","correctIssueUrl":null,"reason":"notice"}]',
        new Set(['m1']),
      ),
    ).toEqual([
      {
        messageId: 'm1',
        correctCategory: 'record',
        correctIssueUrl: null,
        reason: 'notice',
      },
    ]);
  });

  it('tells the model that a record with a null issue URL is a notice with no destination', () => {
    const prompt = buildInboundOpusCheckPrompt({
      rulesText: 'rules',
      criteriaText: 'criteria',
      records: [record('m1')],
    });
    expect(prompt).toContain(
      'correctCategory record with correctIssueUrl null means a notice that needs nothing and has no destination; correctCategory action with correctIssueUrl null means a new task is needed.',
    );
  });
});
