export type InboundCounterpartyKeyRules = {
  serviceDomains: readonly string[];
  notificationPlatformDomains: readonly string[];
  portalRelayDomains: readonly string[];
  dealNumberSubjectPatterns: readonly RegExp[];
  dealNumberTextPattern: RegExp | null;
  dealCodePattern: RegExp | null;
  platformRoomNoticeSubjectPattern: RegExp | null;
  platformRoomIdTextPattern: RegExp | null;
  platformRoomIdBodyPattern: RegExp | null;
};

export const EMPTY_INBOUND_COUNTERPARTY_KEY_RULES: InboundCounterpartyKeyRules =
  {
    serviceDomains: [],
    notificationPlatformDomains: [],
    portalRelayDomains: [],
    dealNumberSubjectPatterns: [],
    dealNumberTextPattern: null,
    dealCodePattern: null,
    platformRoomNoticeSubjectPattern: null,
    platformRoomIdTextPattern: null,
    platformRoomIdBodyPattern: null,
  };
