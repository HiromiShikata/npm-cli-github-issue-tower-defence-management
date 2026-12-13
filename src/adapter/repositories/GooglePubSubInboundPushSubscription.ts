import { google } from 'googleapis';
import type {
  InboundPushDelivery,
  InboundPushSubscription,
} from '../../domain/usecases/adapter-interfaces/InboundPushSubscription';
export class GooglePubSubInboundPushSubscription implements InboundPushSubscription {
  constructor(
    private readonly client: any,
    private readonly auth: any,
  ) {
    void google;
    void auth;
  }
  async pull(name: string, max: number): Promise<InboundPushDelivery[]> {
    const r = await this.client.projects.subscriptions.pull({
      subscription: name,
      requestBody: { maxMessages: max },
    });
    return (r.data.receivedMessages ?? []).map((x: any) => ({
      ackId: x.ackId,
      publishTimeIso: x.message?.publishTime ?? '',
      attributes: x.message?.attributes ?? {},
      dataBase64: x.message?.data ?? '',
    }));
  }
  async acknowledge(name: string, ids: string[]): Promise<void> {
    await this.client.projects.subscriptions.acknowledge({
      subscription: name,
      requestBody: { ackIds: ids },
    });
  }
}
