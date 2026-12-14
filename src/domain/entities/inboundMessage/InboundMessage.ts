export type InboundChannelKind = 'gmail' | 'chat' | 'slack';

export type InboundMessage = {
  messageId: string;
  channel: InboundChannelKind;
  conversationId: string;
  senderAddress: string;
  senderDisplayName?: string | null;
  sentAtIso: string;
  subject: string;
  body: string;
  labelIds: string[];
  isSentByMailbox: boolean;
};

export type CandidateTask = {
  issueUrl: string;
  title: string;
};

export type InboundDestination =
  { kind: 'newTask' } | { kind: 'existingTask'; issueUrl: string };

export type InboundTriageJudgement =
  | { messageId: string; category: 'action'; destination: InboundDestination }
  | {
      messageId: string;
      category: 'record';
      destination: { kind: 'existingTask'; issueUrl: string };
    }
  | { messageId: string; category: 'ignore' };
