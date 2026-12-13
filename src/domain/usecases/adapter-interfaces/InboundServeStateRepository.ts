export type InboundServeState = {
  serviceStartedAtIso: string;
  gmailHistoryId: string | null;
  gmailLastSuccessAtIso: string | null;
  chatLastSuccessAtIso: string | null;
  gmailWatchExpiresAtIso: string | null;
  chatSubscriptionName: string | null;
  chatSubscriptionExpiresAtIso: string | null;
  lastSweepAtIso: string | null;
};
export interface InboundServeStateRepository {
  load(): InboundServeState;
  save(state: InboundServeState): void;
}
