import { inboundServeLogLine } from './inboundServeLogLine';
import * as inboundServeLogLineModule from './inboundServeLogLine';

type InboundSkipReason = 'sentByMailbox' | 'draft' | 'skipLabel';
const inboundSkipLogLine = (
  inboundServeLogLineModule as typeof inboundServeLogLineModule & {
    inboundSkipLogLine: (input: {
      source: 'gmail' | 'chat';
      messageId: string;
      reason: InboundSkipReason;
      dryRun: boolean;
    }) => string;
  }
).inboundSkipLogLine;

describe('inboundSkipLogLine', () => {
  it('writes the exact skipped JSON record followed by a newline', () => {
    const line = inboundSkipLogLine({
      source: 'gmail',
      messageId: 'm1',
      reason: 'sentByMailbox',
      dryRun: false,
    });

    expect(line.endsWith('\n')).toBe(true);
    expect(Object.keys(JSON.parse(line))).toEqual([
      'source',
      'messageId',
      'outcome',
      'reason',
      'dryRun',
    ]);
    expect(JSON.parse(line)).toEqual({
      source: 'gmail',
      messageId: 'm1',
      outcome: 'skipped',
      reason: 'sentByMailbox',
      dryRun: false,
    });
  });
});

describe('inboundServeLogLine', () => {
  it('serializes a destination-free record outcome like no action', () => {
    const line = inboundServeLogLine({
      source: 'gmail',
      messageId: 'm1',
      receivedAtIso: '2026-12-15T00:00:00Z',
      publishTimeIso: '2026-12-15T00:00:01Z',
      processedAtIso: '2026-12-15T00:00:02Z',
      outcome: 'recordedWithoutDestination',
      triageInputTokens: 0,
      triageOutputTokens: 0,
      dryRun: true,
    });
    expect(JSON.parse(line)).toMatchObject({
      outcome: 'recordedWithoutDestination',
    });
  });
  it('writes one JSON line with processing metadata and no message content', () => {
    const line = inboundServeLogLine({
      source: 'gmail',
      messageId: 'm1',
      receivedAtIso: '2026-12-13T00:00:00Z',
      publishTimeIso: '2026-12-13T00:00:01Z',
      processedAtIso: '2026-12-13T00:00:02Z',
      outcome: 'taskCreated',
      triageInputTokens: 10,
      triageOutputTokens: 4,
      dryRun: true,
    });
    expect(line.endsWith('\n')).toBe(true);
    const parsed: unknown = JSON.parse(line);
    expect(parsed).toEqual({
      source: 'gmail',
      messageId: 'm1',
      receivedAtIso: '2026-12-13T00:00:00Z',
      publishTimeIso: '2026-12-13T00:00:01Z',
      processedAtIso: '2026-12-13T00:00:02Z',
      outcome: 'taskCreated',
      triageInputTokens: 10,
      triageOutputTokens: 4,
      dryRun: true,
    });
    expect(line).not.toMatch(/body|subject|sender/);
  });

  it.each([
    {
      name: 'keeps a plain reason',
      reason: 'triage returned no judgement for this message',
      expected: 'triage returned no judgement for this message',
    },
    {
      name: 'redacts bearer and assignment secrets',
      reason: 'Bearer abc123 and token=xyz789',
      expected: 'Bearer <redacted> and token=<redacted>',
    },
    {
      name: 'redacts provider token prefixes and refresh tokens',
      reason: 'ya29.a0AfB and sk-ant-api03-x and 1//0gRefresh_tok',
      expected: '<redacted> and <redacted> and <redacted>',
    },
    {
      name: 'redacts GitHub token prefixes',
      reason:
        'gh failed with ghp_AbCdEfGhIjKlMnOpQrStUvWxYz123456 and github_pat_11ABCDEFG0123456789_abcdefghij',
      expected: 'gh failed with <redacted> and <redacted>',
    },
    {
      name: 'redacts Slack token prefixes',
      reason: `slack failed with ${['xoxb', '123456789012', '1234567890123', 'abcdefghijklmnopqrstuvwx'].join('-')} and ${['xapp', '1', 'A0123456789', '1234567890123', 'abcdef0123456789abcdef'].join('-')}`,
      expected: 'slack failed with <redacted> and <redacted>',
    },
    {
      name: 'redacts quoted key and value pairs',
      reason: 'response {"password": "p4ss", "key" : "k3y"}',
      expected: 'response {"password": "<redacted>", "key" : "<redacted>"}',
    },
  ])('$name', ({ reason, expected }) => {
    const line = inboundServeLogLine({
      source: 'gmail',
      messageId: 'm1',
      receivedAtIso: '2026-12-13T00:00:00Z',
      publishTimeIso: '2026-12-13T00:00:01Z',
      processedAtIso: '2026-12-13T00:00:02Z',
      outcome: 'unjudged',
      triageInputTokens: 0,
      triageOutputTokens: 0,
      dryRun: false,
      reason,
    });
    expect(JSON.parse(line)).toMatchObject({ reason: expected });
  });
});
