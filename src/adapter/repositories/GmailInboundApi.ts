import type { GmailMessageResource } from '../../domain/services/inboundMessage/inboundGmailMessage';
import type { InboundGmailApi } from '../../domain/usecases/adapter-interfaces/InboundGmailApi';
import type { SentMessage } from '../../domain/services/inboundMessage/inboundSentMessageOwner';
export class GmailInboundApi implements InboundGmailApi {
  constructor(
    private readonly client: GmailClient,
    _auth: unknown,
    private readonly watchClient: GmailClient = client,
  ) {}
  async listHistoryMessageIds(
    id: string,
  ): Promise<Awaited<ReturnType<InboundGmailApi['listHistoryMessageIds']>>> {
    try {
      let pageToken: string | undefined;
      let historyId = id;
      const messageIds = new Set<string>();
      const otherMessageIds = new Set<string>();
      const labelChangeMessageIds = new Set<string>();
      const draftMessageIds = new Set<string>();
      do {
        const r = await this.client.users.history.list({
          userId: 'me',
          startHistoryId: id,
          pageToken,
        });
        const h = r.data;
        historyId = h.historyId ?? historyId;
        for (const history of h.history ?? []) {
          const historyMessages = history.messages ?? [];
          const historyLabelChangeRecords = [
            ...(history.labelsAdded ?? []),
            ...(history.labelsRemoved ?? []),
          ];
          const historyMessagesAdded = history.messagesAdded ?? [];
          for (const message of historyMessages)
            if (message.labelIds?.includes('DRAFT') && message.id)
              draftMessageIds.add(message.id);
          for (const record of historyLabelChangeRecords)
            if (
              record.message?.labelIds?.includes('DRAFT') &&
              typeof record.message.id === 'string'
            )
              draftMessageIds.add(record.message.id);
          for (const record of historyMessagesAdded)
            if (
              record.message?.labelIds?.includes('DRAFT') &&
              typeof record.message.id === 'string'
            )
              draftMessageIds.add(record.message.id);
          const historyMessageIds = historyMessages
            .map((message) => message.id)
            .filter(
              (messageId): messageId is string => typeof messageId === 'string',
            );
          const historyLabelChangeMessageIds = historyLabelChangeRecords
            .map((record) => record.message?.id)
            .filter(
              (messageId): messageId is string => typeof messageId === 'string',
            );
          for (const messageId of historyMessageIds)
            otherMessageIds.add(messageId);
          for (const messageId of historyLabelChangeMessageIds)
            labelChangeMessageIds.add(messageId);
          for (const record of historyMessagesAdded)
            if (typeof record.message?.id === 'string')
              messageIds.add(record.message.id);
        }
        pageToken = h.nextPageToken ?? undefined;
      } while (pageToken !== undefined);
      for (const messageId of labelChangeMessageIds)
        otherMessageIds.add(messageId);
      for (const messageId of draftMessageIds) {
        messageIds.delete(messageId);
        otherMessageIds.delete(messageId);
      }
      for (const messageId of messageIds) otherMessageIds.delete(messageId);
      return {
        kind: 'ok',
        historyId,
        messageIds: [...messageIds],
        otherMessageIds: [...otherMessageIds],
      };
    } catch (e) {
      if (isResponseError(e) && e.response?.status === 404)
        return { kind: 'historyExpired' };
      throw e;
    }
  }
  async listMessageIdsSince(after: string) {
    if (typeof this.client.users.messages.list !== 'function')
      throw new Error('Gmail client does not support message listing');
    const ids: string[] = [];
    let pageToken: string | undefined;
    do {
      const r = await this.client.users.messages.list({
        userId: 'me',
        q: `after:${Math.floor(Date.parse(after) / 1000)} -in:drafts`,
        pageToken,
      });
      ids.push(
        ...(r.data.messages ?? [])
          .map((x) => x.id)
          .filter(
            (messageId): messageId is string => typeof messageId === 'string',
          ),
      );
      pageToken = r.data.nextPageToken ?? undefined;
    } while (pageToken !== undefined);
    return ids;
  }
  async findThreadIdByRfcMessageId(
    rfcMessageId: string,
  ): Promise<string | null> {
    if (typeof this.client.users.messages.list !== 'function')
      throw new Error('Gmail client does not support message listing');
    const response = await this.client.users.messages.list({
      userId: 'me',
      q: `rfc822msgid:${rfcMessageId} in:sent`,
      maxResults: 1,
    });
    const threadId = response.data.messages?.[0]?.threadId;
    return typeof threadId === 'string' && threadId !== '' ? threadId : null;
  }
  async listSentMessagesInThread(threadId: string): Promise<SentMessage[]> {
    const response = await this.client.users.threads.get({
      userId: 'me',
      id: threadId,
      format: 'metadata',
      metadataHeaders: ['To'],
    });
    return (response.data.messages ?? []).flatMap((message) => {
      const internalDate = Number(message.internalDate);
      const recipientAddresses =
        message.payload === undefined || message.payload === null
          ? undefined
          : [
              ...new Set(
                (message.payload.headers ?? [])
                  .filter((header) => header.name?.toLowerCase() === 'to')
                  .flatMap((header) =>
                    typeof header.value === 'string'
                      ? (
                          header.value.match(
                            /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi,
                          ) ?? []
                        ).map((address) => address.toLowerCase())
                      : [],
                  ),
              ),
            ];
      return message.labelIds?.includes('SENT') &&
        typeof message.id === 'string' &&
        Number.isFinite(internalDate)
        ? [
            {
              sentMessageId: message.id,
              sentAtIso: new Date(internalDate).toISOString(),
              ...(recipientAddresses === undefined
                ? {}
                : { recipientAddresses }),
            },
          ]
        : [];
    });
  }
  async currentHistoryId() {
    if (typeof this.client.users.getProfile !== 'function')
      throw new Error('Gmail client does not support getProfile');
    const r = await this.client.users.getProfile({ userId: 'me' });
    if (typeof r.data.historyId !== 'string')
      throw new Error('Gmail profile did not include historyId');
    return r.data.historyId;
  }
  async getMessage(id: string) {
    let r;
    try {
      r = await this.client.users.messages.get({
        userId: 'me',
        id,
        format: 'full',
      });
    } catch (e) {
      if (isResponseError(e) && e.response?.status === 404) return null;
      throw e;
    }
    if (!isGmailMessageResource(r.data))
      throw new Error('invalid Gmail message response');
    return r.data;
  }
  async getAttachment(
    messageId: string,
    attachmentId: string,
  ): Promise<Buffer> {
    const attachments = this.client.users.messages.attachments;
    if (attachments === undefined)
      throw new Error('Gmail client does not support attachments');
    const response = await attachments.get({
      userId: 'me',
      messageId,
      id: attachmentId,
    });
    if (typeof response.data.data !== 'string')
      throw new Error('Gmail attachment response did not include data');
    return Buffer.from(response.data.data, 'base64url');
  }
  private readonly labelIds = new Map<string, string>();
  async ensureLabelIds(names: string[]) {
    const out: Record<string, string> = {};
    const missing = names.filter((n) => !this.labelIds.has(n));
    for (const n of names) {
      const cached = this.labelIds.get(n);
      if (cached !== undefined) out[n] = cached;
    }
    if (missing.length === 0) return out;
    const r = await this.client.users.labels.list({ userId: 'me' });
    for (const n of missing) {
      const x = (r.data.labels ?? []).find((l) => l.name === n);
      if (x?.id) out[n] = x.id;
      else {
        const c = await this.client.users.labels.create({
          userId: 'me',
          requestBody: { name: n },
        });
        if (typeof c.data.id !== 'string')
          throw new Error('Gmail label response did not include an id');
        out[n] = c.data.id;
      }
      this.labelIds.set(n, out[n]);
    }
    return out;
  }
  async addLabel(id: string, labelId: string) {
    try {
      await this.client.users.messages.modify({
        userId: 'me',
        id,
        requestBody: { addLabelIds: [labelId] },
      });
    } catch (e) {
      this.labelIds.clear();
      throw e;
    }
  }
  async renewWatch(topic: string) {
    const r = await this.watchClient.users.watch({
      userId: 'me',
      requestBody: { topicName: topic },
    });
    return { expiresAtIso: new Date(Number(r.data.expiration)).toISOString() };
  }
}
const isResponseError = (
  error: unknown,
): error is { response?: { status?: number } } =>
  typeof error === 'object' && error !== null && 'response' in error;
type GmailClient = {
  users: {
    threads: {
      get(input: {
        userId: string;
        id: string;
        format: string;
        metadataHeaders?: string[];
      }): Promise<{
        data: {
          messages?:
            | {
                id?: string | null;
                internalDate?: string | null;
                labelIds?: string[] | null;
                payload?: {
                  headers?:
                    { name?: string | null; value?: string | null }[] | null;
                } | null;
              }[]
            | null;
        };
      }>;
    };
    history: {
      list(input: {
        userId: string;
        startHistoryId: string;
        historyTypes?: string[];
        pageToken?: string;
      }): Promise<{
        data: {
          historyId?: string | null;
          nextPageToken?: string | null;
          history?:
            | {
                messages?:
                  { id?: string | null; labelIds?: string[] | null }[] | null;
                messagesAdded?:
                  | {
                      message?: {
                        id?: string | null;
                        labelIds?: string[] | null;
                      } | null;
                    }[]
                  | null;
                labelsAdded?:
                  | {
                      message?: {
                        id?: string | null;
                        labelIds?: string[] | null;
                      } | null;
                      labelIds?: string[] | null;
                    }[]
                  | null;
                labelsRemoved?:
                  | {
                      message?: {
                        id?: string | null;
                        labelIds?: string[] | null;
                      } | null;
                      labelIds?: string[] | null;
                    }[]
                  | null;
              }[]
            | null;
        };
      }>;
    };
    messages: {
      list?(input: {
        userId: string;
        q: string;
        pageToken?: string;
        maxResults?: number;
      }): Promise<{
        data: {
          messages?: { id?: string | null; threadId?: string | null }[] | null;
          nextPageToken?: string | null;
        };
      }>;
      get(input: {
        userId: string;
        id: string;
        format: string;
      }): Promise<{ data: unknown }>;
      modify(input: {
        userId: string;
        id: string;
        requestBody: { addLabelIds: string[] };
      }): Promise<unknown>;
      attachments?: {
        get(input: {
          userId: string;
          messageId: string;
          id: string;
        }): Promise<{ data: { data?: string | null } }>;
      };
    };
    getProfile?(input: {
      userId: string;
    }): Promise<{ data: { historyId?: string | null } }>;
    labels: {
      list(input: { userId: string }): Promise<{
        data: {
          labels?: { name?: string | null; id?: string | null }[] | null;
        };
      }>;
      create(input: {
        userId: string;
        requestBody: { name: string };
      }): Promise<{ data: { id?: string | null } }>;
    };
    watch(input: {
      userId: string;
      requestBody: { topicName: string };
    }): Promise<{ data: { expiration?: string | null } }>;
  };
};
const isGmailMessageResource = (
  value: unknown,
): value is GmailMessageResource =>
  typeof value === 'object' &&
  value !== null &&
  'id' in value &&
  typeof value.id === 'string' &&
  'threadId' in value &&
  typeof value.threadId === 'string' &&
  'internalDate' in value &&
  typeof value.internalDate === 'string';
