export type InboundChannelKind = 'gmail' | 'chat' | 'slack';

export type InboundThreadHeaders = 'replyHeader' | 'noReplyHeader';

export type InboundMessage = {
  messageId: string;
  channel: InboundChannelKind;
  conversationId: string;
  senderAddress: string;
  senderDisplayName: string | null;
  sentAtIso: string;
  subject: string;
  body: string;
  toAddresses?: string[];
  autoSubmitted?: string;
  hasSenderUnsubscribeHeader?: boolean;
  originalHeaderText?: string;
  labelIds: string[];
  isSentByMailbox: boolean;
  threadHeaders?: InboundThreadHeaders;
  directMessageSpaceName?: string;
  chatSpaceName?: string;
  origin?: 'calendarDecline';
  forwardedSmsOrigin?: string;
  category?: 'action';
};

export type CounterpartySendRecordRank =
  'latestBeforeReceipt' | 'earlierBeforeReceipt';

export type CandidateTaskCommentRecord = {
  createdAtIso: string;
  body: string;
};

export type SharedNameCommentExcerpt = {
  name: string;
  excerpt: string;
};

export type CandidateTask = {
  issueUrl: string;
  title: string;
  body?: string;
  commentBodies?: string[];
  commentRecords?: CandidateTaskCommentRecord[];
  summary?: string;
  sharedNames?: string[];
  sharedNameCommentExcerpts?: SharedNameCommentExcerpt[];
  sharedNamesReadAs?: string[];
  matchedKeys?: string[];
  waitsForSenderFollowUp?: boolean;
  waitsForCounterpartyFollowUp?: boolean;
  recipientRecordedSentMessageIds?: string[];
  mentionExcerpts?: string[];
  labels?: string[];
  counterpartySendRecordRank?: CounterpartySendRecordRank;
};

export type InboundTaskCommentLookupFailure = {
  task: CandidateTask;
  reason: string;
};

export type RecentInboundTaskSearchResult = {
  tasks: CandidateTask[];
  commentLookupFailures: InboundTaskCommentLookupFailure[];
};

export type InboundSameEventDestination = {
  kind: 'sameEventMessage';
  messageId: string;
  fallbackDestination?: InboundNonSameEventDestination;
};

export type InboundNonSameEventDestination =
  | { kind: 'newTask' }
  | { kind: 'existingTask'; issueUrl: string }
  | { kind: 'withoutDestination' };

export type InboundDestination =
  | { kind: 'newTask' }
  | { kind: 'existingTask'; issueUrl: string }
  | InboundSameEventDestination
  | { kind: 'withoutDestination' };

export type InboundTriageJudgement =
  | { messageId: string; category: 'action'; destination: InboundDestination }
  | {
      messageId: string;
      category: 'record';
      destination: InboundDestination;
    }
  | {
      messageId: string;
      category: 'ignore';
      connectedTaskUrl?: string;
    };
