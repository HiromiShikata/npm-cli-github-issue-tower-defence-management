import type {
  InboundTriageCategory,
  InboundTriageRecord,
} from '../../entities/inboundMessage/InboundTriageRecord';
import { INBOUND_TRIAGE_PROMPT_MAX_BYTES } from './inboundTriage';
export const inboundTriageDecisionHasEffect = (
  category: InboundTriageCategory,
  issueUrl: string | null,
): boolean =>
  category === 'action' || (category === 'record' && issueUrl !== null);
export type InboundOpusError = {
  messageId: string;
  correctCategory: InboundTriageCategory;
  correctIssueUrl: string | null;
  reason: string;
};
export const isInboundOpusErrorForTriageCreatedIssue = (input: {
  error: InboundOpusError;
  record: InboundTriageRecord | null;
}): boolean =>
  input.record !== null &&
  input.record.message.messageId === input.error.messageId &&
  input.record.issueCreatedByTriage === true &&
  input.record.issueUrl !== null &&
  input.error.correctIssueUrl === input.record.issueUrl &&
  input.error.correctCategory !== 'ignore';
export const INBOUND_OPUS_CHECK_ERROR_KEYS = [
  'messageId',
  'correctCategory',
  'correctIssueUrl',
  'reason',
] as const;
export const INBOUND_OPUS_CHECK_CATEGORIES = [
  'action',
  'record',
  'ignore',
] as const;
export const buildInboundOpusCheckPrompt = (input: {
  rulesText: string;
  criteriaText: string;
  records: InboundTriageRecord[];
}): string =>
  [
    'You verify inbound message triage.',
    'Rules:',
    input.rulesText,
    'Criteria:',
    input.criteriaText,
    'For each record:',
    ...input.records.map((record) =>
      [
        `messageId: ${record.message.messageId}`,
        `channel: ${record.message.channel}`,
        `sender: ${record.message.senderAddress}`,
        `sentAt: ${record.message.sentAtIso}`,
        `subject: ${record.message.subject}`,
        `body: ${record.message.body}`,
        `Haiku category: ${record.category}`,
        `linked issue: ${
          record.issueUrl === null
            ? 'none'
            : `${record.issueUrl}${
                record.issueCreatedByTriage === true
                  ? ' (created by the Haiku action triage of this message; it did not exist when this message was triaged, so it is not a candidate task)'
                  : ''
              }`
        }`,
      ].join('\n'),
    ),
    'Output only JSON, no prose, no code fence, as a JSON array shaped as:',
    `[${JSON.stringify({
      messageId: '<id>',
      correctCategory: INBOUND_OPUS_CHECK_CATEGORIES.join('|'),
      correctIssueUrl: 'https://github.com/<owner>/<repo>/issues/<n>',
      reason: '<non-empty explanation>',
    })}]`,
    `Each error item must be an object with exactly the four keys ${INBOUND_OPUS_CHECK_ERROR_KEYS.join(', ')}`,
    'messageId must be one of the messageId values listed above',
    `correctCategory: one of ${INBOUND_OPUS_CHECK_CATEGORIES.join(' | ')}`,
    'correctIssueUrl: null or a GitHub issue URL https://github.com/<owner>/<repo>/issues/<n>',
    'correctCategory record with correctIssueUrl null means a notice that needs nothing and has no destination; correctCategory action with correctIssueUrl null means a new task is needed.',
    'Example: [{"messageId":"m1","correctCategory":"action","correctIssueUrl":"https://github.com/example-org/example-tasks/issues/1","reason":"wrong"}]',
    'If there are no errors, output [] only.',
  ].join('\n');
export const packInboundOpusCheckBatches = (input: {
  rulesText: string;
  criteriaText: string;
  records: InboundTriageRecord[];
}): InboundTriageRecord[][] => {
  const batches: InboundTriageRecord[][] = [];
  let current: InboundTriageRecord[] = [];
  for (const record of input.records) {
    const candidate = [...current, record];
    if (
      Buffer.byteLength(
        buildInboundOpusCheckPrompt({ ...input, records: candidate }),
        'utf8',
      ) <= INBOUND_TRIAGE_PROMPT_MAX_BYTES
    ) {
      current = candidate;
    } else {
      if (current.length === 0) batches.push([record]);
      else {
        batches.push(current);
        current = [];
        if (
          Buffer.byteLength(
            buildInboundOpusCheckPrompt({ ...input, records: [record] }),
            'utf8',
          ) <= INBOUND_TRIAGE_PROMPT_MAX_BYTES
        )
          current = [record];
        else batches.push([record]);
      }
    }
  }
  if (current.length) batches.push(current);
  return batches;
};
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const isInboundOpusCheckCategory = (
  value: unknown,
): value is InboundTriageCategory =>
  INBOUND_OPUS_CHECK_CATEGORIES.some((category) => category === value);
export const parseInboundOpusCheckOutput = (
  rawText: string,
  knownMessageIds: ReadonlySet<string>,
): InboundOpusError[] => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new Error('Opus check output must be a JSON array');
  }
  if (!Array.isArray(parsed))
    throw new Error('Opus check output must be a JSON array');
  return parsed.map((item) => {
    if (
      !isRecord(item) ||
      Object.keys(item).length !== INBOUND_OPUS_CHECK_ERROR_KEYS.length ||
      !INBOUND_OPUS_CHECK_ERROR_KEYS.every((key) => Object.hasOwn(item, key))
    )
      throw new Error('invalid Opus check error');
    const { messageId, correctCategory, correctIssueUrl, reason } = item;
    if (
      typeof messageId !== 'string' ||
      !knownMessageIds.has(messageId) ||
      !isInboundOpusCheckCategory(correctCategory) ||
      (correctIssueUrl !== null &&
        (typeof correctIssueUrl !== 'string' ||
          !/^https:\/\/github\.com\/[^/]+\/[^/]+\/issues\/\d+$/.test(
            correctIssueUrl,
          ))) ||
      typeof reason !== 'string' ||
      reason.trim() === ''
    )
      throw new Error('invalid Opus check error');
    return {
      messageId,
      correctCategory,
      correctIssueUrl,
      reason,
    };
  });
};
export const inboundRuleFixTaskTitleOf = (nowIso: string): string =>
  `判定の基準を直す（${nowIso.slice(0, 10)}）`;
const INBOUND_RULE_FIX_TASK_TITLE_PATTERN =
  /^判定の基準を直す（\d{4}-\d{2}-\d{2}）/;
export const isInboundRuleFixTaskTitle = (title: string): boolean =>
  INBOUND_RULE_FIX_TASK_TITLE_PATTERN.test(title);
export const inboundRuleFixTaskBodyOf = (input: {
  errors: InboundOpusError[];
  recordsByMessageId: ReadonlyMap<string, InboundTriageRecord>;
}): string =>
  input.errors
    .map((error) => {
      const record = input.recordsByMessageId.get(error.messageId);
      return `messageId: ${error.messageId}\nHaiku category: ${record?.category ?? 'unknown'}\nCorrect category: ${error.correctCategory}\nCorrect issue: ${error.correctIssueUrl ?? 'none'}\nReason: ${error.reason}`;
    })
    .join('\n\n');
