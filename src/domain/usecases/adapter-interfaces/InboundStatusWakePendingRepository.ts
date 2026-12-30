import { InboundMessage } from '../../entities/inboundMessage/InboundMessage';
import { PersonToUsJudgement } from '../../services/inboundMessage/inboundStatusWakeTrigger';

export type InboundStatusWakePendingRecord = {
  issueUrl: string;
  message: InboundMessage;
  personToUs: PersonToUsJudgement;
  commentedAtIso: string;
};

export interface InboundStatusWakePendingRepository {
  load(): Promise<InboundStatusWakePendingRecord[]>;
  update(
    change: (
      records: InboundStatusWakePendingRecord[],
    ) => InboundStatusWakePendingRecord[],
  ): Promise<void>;
}
