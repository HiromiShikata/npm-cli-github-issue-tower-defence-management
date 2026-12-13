import type { OpusCheckState } from '../../services/inboundMessage/inboundOpusCheckSchedule';
export interface InboundOpusCheckStateRepository {
  read(): Promise<unknown>;
  write(state: OpusCheckState): Promise<void>;
}
