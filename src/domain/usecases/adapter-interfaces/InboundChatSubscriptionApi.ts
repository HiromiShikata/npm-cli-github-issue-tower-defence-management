export interface InboundChatSubscriptionApi {
  ensureSubscription(input: {
    existingName: string | null;
    expiresAtIso: string | null;
    nowIso: string;
    marginMinutes: number;
  }): Promise<{ name: string; expireTimeIso: string }>;
}
