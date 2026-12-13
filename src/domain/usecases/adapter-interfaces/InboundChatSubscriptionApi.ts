export interface InboundChatSubscriptionApi {
  ensureSubscription(input: {
    existingName: string | null;
    expiresAtIso: string | null;
    nowIso: string;
    marginMinutes: number;
    targetResource: string;
    eventType: string;
    notificationTopicName: string;
  }): Promise<{ name: string; expireTimeIso: string }>;
}
