import { needsRenewal } from '../../domain/services/inboundMessage/inboundRenewal';
import type { InboundChatSubscriptionApi } from '../../domain/usecases/adapter-interfaces/InboundChatSubscriptionApi';
export class GoogleChatInboundSubscriptionApi implements InboundChatSubscriptionApi {
  constructor(
    private readonly client: {
      subscriptions: {
        create(input: { requestBody: Record<string, never> }): Promise<{
          data: { name?: string | null; expireTime?: string | null };
        }>;
      };
    },
    _auth: unknown,
  ) {}
  async ensureSubscription(i: {
    existingName: string | null;
    expiresAtIso: string | null;
    nowIso: string;
    marginMinutes: number;
  }): Promise<{ name: string; expireTimeIso: string }> {
    if (
      i.existingName &&
      typeof i.expiresAtIso === 'string' &&
      !needsRenewal({
        expiresAtIso: i.expiresAtIso,
        nowIso: i.nowIso,
        marginMinutes: i.marginMinutes,
      })
    ) {
      return { name: i.existingName, expireTimeIso: i.expiresAtIso };
    }
    const r = await this.client.subscriptions.create({ requestBody: {} });
    if (
      typeof r.data.name !== 'string' ||
      typeof r.data.expireTime !== 'string'
    )
      throw new Error('invalid Chat subscription response');
    return { name: r.data.name, expireTimeIso: r.data.expireTime };
  }
}
