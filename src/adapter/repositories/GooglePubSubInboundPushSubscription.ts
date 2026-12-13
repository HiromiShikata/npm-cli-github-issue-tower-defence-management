import type {
  InboundPushDelivery,
  InboundPushSubscription,
} from '../../domain/usecases/adapter-interfaces/InboundPushSubscription';
export class GooglePubSubInboundPushSubscription implements InboundPushSubscription {
  constructor(
    private readonly client: {
      projects: {
        subscriptions: {
          pull(input: {
            subscription: string;
            requestBody: { maxMessages: number };
          }): Promise<{
            data: {
              receivedMessages?:
                | {
                    ackId?: string | null;
                    message?: {
                      publishTime?: string | null;
                      attributes?: Record<string, string> | null;
                      data?: string | null;
                    } | null;
                  }[]
                | null;
            };
          }>;
          acknowledge(input: {
            subscription: string;
            requestBody: { ackIds: string[] };
          }): Promise<unknown>;
        };
      };
    },
    _auth: unknown,
  ) {}
  async pull(name: string, max: number): Promise<InboundPushDelivery[]> {
    const r = await this.client.projects.subscriptions.pull({
      subscription: name,
      requestBody: { maxMessages: max },
    });
    return (r.data.receivedMessages ?? []).flatMap((x) => {
      if (typeof x.ackId !== 'string') return [];
      return [
        {
          ackId: x.ackId,
          publishTimeIso: x.message?.publishTime ?? '',
          attributes: x.message?.attributes ?? {},
          dataBase64: x.message?.data ?? '',
        },
      ];
    });
  }
  async acknowledge(name: string, ids: string[]): Promise<void> {
    const ackIds = ids.filter((id) => id.length > 0);
    if (ackIds.length === 0) return;
    await this.client.projects.subscriptions.acknowledge({
      subscription: name,
      requestBody: { ackIds },
    });
  }
}
