import type {
  InboundTriageCategory,
  InboundTriageRecord,
} from '../../entities/inboundMessage/InboundTriageRecord';
import { INBOUND_TRIAGE_PROMPT_MAX_BYTES } from './inboundTriage';
export type InboundOpusError = {
  messageId: string;
  correctCategory: InboundTriageCategory;
  correctIssueUrl: string | null;
  reason: string;
};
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
        `linked issue: ${record.issueUrl ?? 'none'}`,
      ].join('\n'),
    ),
    'Answer only with a JSON array of errors.',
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
      if (current.length === 0)
        throw new Error(
          'Opus check prompt exceeds the single-argument size limit',
        );
      batches.push(current);
      current = [record];
      if (
        Buffer.byteLength(
          buildInboundOpusCheckPrompt({ ...input, records: current }),
          'utf8',
        ) > INBOUND_TRIAGE_PROMPT_MAX_BYTES
      )
        throw new Error(
          'Opus check prompt exceeds the single-argument size limit',
        );
    }
  }
  if (current.length) batches.push(current);
  return batches;
};
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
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
      Object.keys(item).length !== 4 ||
      !Object.hasOwn(item, 'messageId') ||
      !Object.hasOwn(item, 'correctCategory') ||
      !Object.hasOwn(item, 'correctIssueUrl') ||
      !Object.hasOwn(item, 'reason')
    )
      throw new Error('invalid Opus check error');
    const { messageId, correctCategory, correctIssueUrl, reason } = item;
    if (
      typeof messageId !== 'string' ||
      !knownMessageIds.has(messageId) ||
      !['action', 'record', 'ignore'].includes(String(correctCategory)) ||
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
      correctCategory:
        correctCategory === 'action' ||
        correctCategory === 'record' ||
        correctCategory === 'ignore'
          ? correctCategory
          : 'ignore',
      correctIssueUrl,
      reason,
    };
  });
};
export const inboundRuleFixTaskTitleOf = (nowIso: string): string =>
  `判定の基準を直す（${nowIso.slice(0, 10)}）`;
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
