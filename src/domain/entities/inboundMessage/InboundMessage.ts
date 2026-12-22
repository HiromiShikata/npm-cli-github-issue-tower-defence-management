export type InboundChannelKind = 'gmail' | 'chat' | 'slack';

export type InboundThreadHeaders = 'replyHeader' | 'noReplyHeader';

export type InboundMessage = {
  messageId: string;
  channel: InboundChannelKind;
  conversationId: string;
  senderAddress: string;
  senderDisplayName: string | null;
  sentAtIso: string;
  receivedAtIso?: string;
  subject: string;
  body: string;
  labelIds: string[];
  isSentByMailbox: boolean;
  threadHeaders?: InboundThreadHeaders;
  directMessageSpaceName?: string;
  chatSpaceName?: string;
};

export type CandidateTask = {
  issueUrl: string;
  title: string;
  body?: string;
  summary?: string;
  activity?: {
    hostnames: string[];
    hostnameTotal: number;
    connectedToSenderDomain: boolean;
  };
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
