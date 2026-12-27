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
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const isInboundMessage = (value: unknown): value is InboundMessage =>
  isRecord(value) &&
  typeof value.messageId === 'string' &&
  typeof value.channel === 'string' &&
  typeof value.conversationId === 'string' &&
  typeof value.senderAddress === 'string' &&
  typeof value.sentAtIso === 'string' &&
  typeof value.subject === 'string' &&
  typeof value.body === 'string' &&
  Array.isArray(value.labelIds) &&
  value.labelIds.every((labelId) => typeof labelId === 'string') &&
  typeof value.isSentByMailbox === 'boolean';
const isPendingFollowUp = (value: unknown): value is PendingFollowUp =>
  isRecord(value) &&
  isInboundMessage(value.message) &&
  ['action', 'record', 'ignore'].includes(String(value.correctCategory)) &&
  isNullableString(value.correctIssueUrl) &&
  typeof value.reason === 'string';
const isRuleFixTask = (
  value: unknown,
): value is { title: string; body: string } =>
  isRecord(value) &&
  typeof value.title === 'string' &&
  typeof value.body === 'string';
const isOpusCheckState = (value: unknown): value is OpusCheckState =>
  typeof value === 'object' &&
  value !== null &&
  'startedAtIso' in value &&
  typeof value.startedAtIso === 'string' &&
  'checksCompleted' in value &&
  typeof value.checksCompleted === 'number' &&
  Number.isFinite(value.checksCompleted) &&
  (!('checkFingerprint' in value) ||
    typeof value.checkFingerprint === 'string') &&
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
  (!('consecutiveFailedChecks' in value) ||
    (typeof value.consecutiveFailedChecks === 'number' &&
      Number.isInteger(value.consecutiveFailedChecks) &&
      value.consecutiveFailedChecks >= 0)) &&
  'pendingFollowUps' in value &&
  Array.isArray(value.pendingFollowUps) &&
  value.pendingFollowUps.every(isPendingFollowUp) &&
  'pendingRuleFixTask' in value &&
  (value.pendingRuleFixTask === null ||
    isRuleFixTask(value.pendingRuleFixTask));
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
