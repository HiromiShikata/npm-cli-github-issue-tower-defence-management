import type { OpusCheckState } from '../../domain/services/inboundMessage/inboundOpusCheckSchedule';
import type { InboundOpusCheckStateRepository } from '../../domain/usecases/adapter-interfaces/InboundOpusCheckStateRepository';
import {
  readJsonFileOrNull,
  writeJsonFileAtomically,
} from './inboundStateJsonFile';
export class NodeFileInboundOpusCheckStateRepository implements InboundOpusCheckStateRepository {
  constructor(private readonly filePath: string) {}
  async read(): Promise<OpusCheckState | null> {
    const value = await readJsonFileOrNull(this.filePath);
    if (value === null) return null;
    if (typeof value !== 'object' || value === null)
      throw new Error(
        `inbound Opus state has an unexpected shape: ${this.filePath}`,
      );
    return value as OpusCheckState;
  }
  async write(state: OpusCheckState): Promise<void> {
    await writeJsonFileAtomically(this.filePath, state);
  }
}
