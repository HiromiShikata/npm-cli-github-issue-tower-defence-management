import type {
  CandidateTask,
  InboundMessage,
  InboundTriageJudgement,
} from '../../entities/inboundMessage/InboundMessage';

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
  gmailHeldDeliveryKeys?: string[];
  chatHeldDeliveryKeys?: string[];
  consumedCodeHolds?: { messageId: string; dueAtIso: string }[];
  gmailGoneMessageIds?: string[];
  gmailPendingRetries?: { messageId: string; firstFailedAtIso: string }[];
  newTaskCapWaiting?: NewTaskCapWaitingInboundMessage[];
  gmailPendingLabels?: {
    messageId: string;
    labelName: string;
    firstFailedAtIso: string;
  }[];
};
export type NewTaskCapWaitingInboundMessage = {
  message: InboundMessage;
  judgement: InboundTriageJudgement;
  sentRecordTasks: CandidateTask[];
  writtenIssueUrls: string[] | null;
  source: 'gmail' | 'chat';
  publishTimeIso: string;
  receivedAtIso: string;
  historyFetchedAtIso: string | null;
  pullStartedAtIso: string | null;
  pullEndedAtIso: string | null;
  lockAcquiredAtIso: string | null;
  candidateSearchStartedAtIso: string | null;
  candidateSearchEndedAtIso: string | null;
  triageStartedAtIso: string | null;
  triageEndedAtIso: string | null;
  waitStartedAtIso: string;
};

export interface InboundServeStateRepository {
  load(): InboundServeState;
  update(
    change: (current: InboundServeState) => Partial<InboundServeState>,
  ): InboundServeState;
}
