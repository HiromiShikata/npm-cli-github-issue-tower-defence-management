import { google } from 'googleapis';
import { needsRenewal } from '../../domain/services/inboundMessage/inboundRenewal';
import type { InboundChatSubscriptionApi } from '../../domain/usecases/adapter-interfaces/InboundChatSubscriptionApi';
export class GoogleChatInboundSubscriptionApi implements InboundChatSubscriptionApi {
  constructor(
    private readonly client: any,
    private readonly auth: any,
  ) {
    void google;
    void auth;
  }
  async ensureSubscription(i: any) {
    if (
      i.existingName &&
      !needsRenewal({
        expiresAtIso: i.expiresAtIso,
        nowIso: i.nowIso,
        marginMinutes: i.marginMinutes,
      })
    ) {
      return { name: i.existingName, expireTimeIso: i.expiresAtIso };
    }
    const r = await this.client.subscriptions.create({ requestBody: {} });
    return { name: r.data.name, expireTimeIso: r.data.expireTime };
  }
}
