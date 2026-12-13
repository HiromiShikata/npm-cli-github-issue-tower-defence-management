import type { OpusCheckState } from '../../services/inboundMessage/inboundOpusCheckSchedule';
export interface InboundOpusCheckStateRepository {
  read(): Promise<OpusCheckState | null>;
  write(state: OpusCheckState): Promise<void>;
}
