import { google } from 'googleapis';
import type { InboundGmailApi } from '../../domain/usecases/adapter-interfaces/InboundGmailApi';
export class GmailInboundApi implements InboundGmailApi {
  constructor(
    private readonly client: any,
    private readonly auth: any,
  ) {
    void google;
    void auth;
  }
  async listHistoryMessageIds(id: string) {
    try {
      const r = await this.client.users.history.list({
        userId: 'me',
        startHistoryId: id,
        historyTypes: ['messageAdded'],
      });
      const h = r.data;
      return {
        kind: 'ok' as const,
        historyId: h.historyId,
        messageIds: (h.history ?? []).flatMap((x: any) =>
          (x.messagesAdded ?? []).map((y: any) => y.message.id),
        ),
      };
    } catch (e) {
      if ((e as any).response?.status === 404)
        return { kind: 'historyExpired' as const };
      throw e;
    }
  }
  async listMessageIdsSince(after: string) {
    const r = await this.client.users.messages.list({
      userId: 'me',
      q: `after:${Math.floor(Date.parse(after) / 1000)}`,
    });
    return (r.data.messages ?? []).map((x: any) => x.id);
  }
  async currentHistoryId() {
    const r = await this.client.users.getProfile({ userId: 'me' });
    return r.data.historyId;
  }
  async getMessage(id: string) {
    const r = await this.client.users.messages.get({
      userId: 'me',
      id,
      format: 'full',
    });
    return r.data;
  }
  async ensureLabelIds(names: string[]) {
    const r = await this.client.users.labels.list({ userId: 'me' });
    const out: Record<string, string> = {};
    for (const n of names) {
      const x = (r.data.labels ?? []).find((l: any) => l.name === n);
      if (x) out[n] = x.id;
      else {
        const c = await this.client.users.labels.create({
          userId: 'me',
          requestBody: { name: n },
        });
        out[n] = c.data.id;
      }
    }
    return out;
  }
  async addLabel(id: string, labelId: string) {
    await this.client.users.messages.modify({
      userId: 'me',
      id,
      requestBody: { addLabelIds: [labelId] },
    });
  }
  async renewWatch(topic: string) {
    const r = await this.client.users.watch({
      userId: 'me',
      requestBody: { topicName: topic },
    });
    return { expiresAtIso: new Date(Number(r.data.expiration)).toISOString() };
  }
}
