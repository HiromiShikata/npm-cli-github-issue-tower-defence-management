export type InboundPushDelivery = {
  ackId: string;
  publishTimeIso: string;
  attributes: Record<string, string>;
  dataBase64: string;
};
export interface InboundPushSubscription {
  pull(
    subscriptionName: string,
    maxMessages: number,
  ): Promise<InboundPushDelivery[]>;
  acknowledge(subscriptionName: string, ackIds: string[]): Promise<void>;
}
