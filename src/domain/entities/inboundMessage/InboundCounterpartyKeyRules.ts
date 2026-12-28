export type InboundCounterpartyKeyRules = {
  serviceDomains: readonly string[];
  portalRelayDomains: readonly string[];
  dealNumberSubjectPatterns: readonly RegExp[];
  dealCodePattern: RegExp | null;
  platformRoomNoticeSubjectPattern: RegExp | null;
  platformRoomIdBodyPattern: RegExp | null;
};

export const EMPTY_INBOUND_COUNTERPARTY_KEY_RULES: InboundCounterpartyKeyRules =
  {
    serviceDomains: [],
    portalRelayDomains: [],
    dealNumberSubjectPatterns: [],
    dealCodePattern: null,
    platformRoomNoticeSubjectPattern: null,
    platformRoomIdBodyPattern: null,
  };
