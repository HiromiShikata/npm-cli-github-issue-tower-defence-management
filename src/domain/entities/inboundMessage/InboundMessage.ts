export type InboundChannelKind = 'gmail' | 'chat' | 'slack';
export type InboundMessageOrigin = 'person' | 'automated';

export type InboundMessage = {
  messageId: string;
  channel: InboundChannelKind;
  conversationId: string;
  senderAddress: string;
  senderDisplayName: string | null;
  sentAtIso: string;
  subject: string;
  body: string;
  labelIds: string[];
  isSentByMailbox: boolean;
};

export type CandidateTask = {
  issueUrl: string;
  title: string;
  summary?: string;
};

export type InboundDestination =
  | { kind: 'newTask' }
  | { kind: 'existingTask'; issueUrl: string }
  | { kind: 'withoutDestination' };

export type InboundTriageJudgement =
  | {
      messageId: string;
      category: 'action';
      destination: InboundDestination;
      origin?: InboundMessageOrigin;
    }
  | {
      messageId: string;
      category: 'record';
      destination:
        | { kind: 'existingTask'; issueUrl: string }
        | { kind: 'withoutDestination' };
      origin?: InboundMessageOrigin;
    }
  | { messageId: string; category: 'ignore'; origin?: InboundMessageOrigin };
