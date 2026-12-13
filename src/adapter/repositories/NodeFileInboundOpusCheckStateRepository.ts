import type { OpusCheckState } from '../../domain/services/inboundMessage/inboundOpusCheckSchedule';
import type { PendingFollowUp } from '../../domain/entities/inboundMessage/InboundPendingFollowUp';
import type { InboundMessage } from '../../domain/entities/inboundMessage/InboundMessage';
import type { InboundOpusCheckStateRepository } from '../../domain/usecases/adapter-interfaces/InboundOpusCheckStateRepository';
import {
  readJsonFileOrNull,
  writeJsonFileAtomically,
} from './inboundStateJsonFile';
const isNullableString = (value: unknown): value is string | null =>
  value === null || typeof value === 'string';
const isInboundMessage = (value: unknown): value is InboundMessage =>
  (() => {
    if (typeof value !== 'object' || value === null) return false;
    const record = value as Record<string, unknown>;
    return (
      typeof record.messageId === 'string' &&
      typeof record.channel === 'string' &&
      typeof record.conversationId === 'string' &&
      typeof record.senderAddress === 'string' &&
      typeof record.sentAtIso === 'string' &&
      typeof record.subject === 'string' &&
      typeof record.body === 'string' &&
      Array.isArray(record.labelIds) &&
      record.labelIds.every((labelId) => typeof labelId === 'string') &&
      typeof record.isSentByMailbox === 'boolean'
    );
  })();
const isPendingFollowUp = (value: unknown): value is PendingFollowUp =>
  (() => {
    if (typeof value !== 'object' || value === null) return false;
    const record = value as Record<string, unknown>;
    return (
      isInboundMessage(record.message) &&
      ['action', 'record', 'ignore'].includes(String(record.correctCategory)) &&
      isNullableString(record.correctIssueUrl) &&
      typeof record.reason === 'string'
    );
  })();
const isOpusCheckState = (value: unknown): value is OpusCheckState =>
  typeof value === 'object' &&
  value !== null &&
  'startedAtIso' in value &&
  typeof value.startedAtIso === 'string' &&
  'checksCompleted' in value &&
  typeof value.checksCompleted === 'number' &&
  Number.isFinite(value.checksCompleted) &&
  'lastCheckedAtIso' in value &&
  isNullableString(value.lastCheckedAtIso) &&
  'nextDueAtIso' in value &&
  isNullableString(value.nextDueAtIso) &&
  'stable' in value &&
  typeof value.stable === 'boolean' &&
  'lastFailureAtIso' in value &&
  isNullableString(value.lastFailureAtIso) &&
  'totalInputTokens' in value &&
  typeof value.totalInputTokens === 'number' &&
  Number.isFinite(value.totalInputTokens) &&
  'totalOutputTokens' in value &&
  typeof value.totalOutputTokens === 'number' &&
  Number.isFinite(value.totalOutputTokens) &&
  'consumedRecordCount' in value &&
  typeof value.consumedRecordCount === 'number' &&
  Number.isInteger(value.consumedRecordCount) &&
  value.consumedRecordCount >= 0 &&
  'pendingFollowUps' in value &&
  Array.isArray(value.pendingFollowUps) &&
  value.pendingFollowUps.every(isPendingFollowUp) &&
  'pendingRuleFixTask' in value &&
  (value.pendingRuleFixTask === null ||
    (typeof value.pendingRuleFixTask === 'object' &&
      value.pendingRuleFixTask !== null &&
      typeof (value.pendingRuleFixTask as Record<string, unknown>).title ===
        'string' &&
      typeof (value.pendingRuleFixTask as Record<string, unknown>).body ===
        'string'));
export class NodeFileInboundOpusCheckStateRepository implements InboundOpusCheckStateRepository {
  constructor(private readonly filePath: string) {}
  async read(): Promise<OpusCheckState | null> {
    const value = await readJsonFileOrNull(this.filePath);
    if (value === null) return null;
    if (typeof value !== 'object' || value === null)
      throw new Error(
        `inbound Opus state has an unexpected shape: ${this.filePath}`,
      );
    if (!isOpusCheckState(value))
      throw new Error(
        `inbound Opus state has an unexpected shape: ${this.filePath}`,
      );
    return value;
  }
  async write(state: OpusCheckState): Promise<void> {
    await writeJsonFileAtomically(this.filePath, state);
  }
}
