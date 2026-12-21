export type InboundChannelKind = 'gmail' | 'chat' | 'slack';

export type InboundMessage = {
  messageId: string;
  channel: InboundChannelKind;
  conversationId: string;
  senderAddress: string;
  senderHeaderAddress?: string;
  senderDisplayName: string | null;
  sentAtIso: string;
  subject: string;
  body: string;
  labelIds: string[];
  isSentByMailbox: boolean;
  directMessageSpaceName?: string;
  chatSpaceName?: string;
};

export type CandidateTask = {
  issueUrl: string;
  title: string;
  body?: string;
  summary?: string;
};

export type InboundDestination =
  | { kind: 'newTask' }
  | { kind: 'existingTask'; issueUrl: string }
  | { kind: 'withoutDestination' };

export type InboundTriageJudgement =
  | { messageId: string; category: 'action'; destination: InboundDestination }
  | {
      messageId: string;
      category: 'record';
      destination:
        | { kind: 'existingTask'; issueUrl: string }
        | { kind: 'withoutDestination' };
    }
  | { messageId: string; category: 'ignore' };
