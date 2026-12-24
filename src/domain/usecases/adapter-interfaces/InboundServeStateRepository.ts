export type InboundServeState = {
  serviceStartedAtIso: string;
  gmailHistoryId: string | null;
  gmailLastSuccessAtIso: string | null;
  gmailMessagesListedAtIso: string | null;
  chatLastSuccessAtIso: string | null;
  gmailWatchExpiresAtIso: string | null;
  chatSubscriptionName: string | null;
  chatSubscriptionExpiresAtIso: string | null;
  lastSweepAtIso: string | null;
  chatBaselineAtIso: string | null;
  recentNewTaskCreatedAtIso: string[];
  gmailListFloorIso?: string | null;
  gmailHistoryCursorObtainedAtIso?: string | null;
  gmailHeldDeliveriesPending?: boolean;
  chatHeldDeliveriesPending?: boolean;
  consumedCodeHolds?: { messageId: string; dueAtIso: string }[];
  gmailGoneMessageIds?: string[];
  gmailPendingRetries?: { messageId: string; firstFailedAtIso: string }[];
  gmailPendingLabels?: {
    messageId: string;
    labelName: string;
    firstFailedAtIso: string;
  }[];
};
export interface InboundServeStateRepository {
  load(): InboundServeState;
  update(
    change: (current: InboundServeState) => Partial<InboundServeState>,
  ): InboundServeState;
}
