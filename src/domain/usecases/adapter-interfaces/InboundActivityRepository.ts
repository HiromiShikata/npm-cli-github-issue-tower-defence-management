import type { InboundActivityRecord } from '../../entities/inboundMessage/InboundActivity';
export type InboundActivityWindow = { sinceIso: string; untilIso: string };
export type InboundActivityReadResult = {
  records: InboundActivityRecord[];
  problems: string[];
};
export interface InboundActivityRepository {
  readActivity(
    window: InboundActivityWindow,
  ): Promise<InboundActivityReadResult>;
}
