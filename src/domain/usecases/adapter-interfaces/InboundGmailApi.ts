import type { GmailMessageResource } from '../../services/inboundMessage/inboundGmailMessage';
import type { SentMessage } from '../../services/inboundMessage/inboundSentMessageOwner';
export interface InboundGmailApi {
  listHistoryMessageIds(id: string): Promise<
    | {
        kind: 'ok';
        historyId: string;
        messageIds: string[];
        otherMessageIds?: string[];
      }
    | { kind: 'historyExpired' }
  >;
  listMessageIdsSince(iso: string): Promise<string[]>;
  findThreadIdByRfcMessageId?(rfcMessageId: string): Promise<string | null>;
  listSentMessagesInThread?(threadId: string): Promise<SentMessage[]>;
  currentHistoryId(): Promise<string>;
  getMessage(id: string): Promise<GmailMessageResource | null>;
  getAttachment?: (messageId: string, attachmentId: string) => Promise<Buffer>;
  ensureLabelIds(names: string[]): Promise<Record<string, string>>;
  addLabel(id: string, labelId: string): Promise<void>;
  renewWatch(topic: string): Promise<{ expiresAtIso: string }>;
}
