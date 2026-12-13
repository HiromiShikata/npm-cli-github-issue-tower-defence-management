import type { OpusCheckState } from '../../domain/services/inboundMessage/inboundOpusCheckSchedule';
import type { InboundOpusCheckStateRepository } from '../../domain/usecases/adapter-interfaces/InboundOpusCheckStateRepository';
import {
  readJsonFileOrNull,
  writeJsonFileAtomically,
} from './inboundStateJsonFile';
const isNullableString = (value: unknown): value is string | null =>
  value === null || typeof value === 'string';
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
  value.consumedRecordCount >= 0;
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
