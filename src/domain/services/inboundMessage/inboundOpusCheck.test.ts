import {
  buildInboundOpusCheckPrompt,
  packInboundOpusCheckBatches,
  parseInboundOpusCheckOutput,
  inboundRuleFixTaskBodyOf,
  inboundRuleFixTaskTitleOf,
} from './inboundOpusCheck';
import type { InboundTriageRecord } from '../../entities/inboundMessage/InboundTriageRecord';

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
const documentedErrorExample =
  '{"messageId":"m1","correctCategory":"action","correctIssueUrl":"https://github.com/example-org/example-tasks/issues/1","reason":"wrong"}';
describe('inbound Opus check', () => {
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
  it('packs greedily, handles empty input, and rejects an oversized single record', () => {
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
    expect(() =>
      packInboundOpusCheckBatches({
        rulesText: 'x'.repeat(120000),
        criteriaText: '',
        records: [record('m1')],
      }),
    ).toThrow();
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
