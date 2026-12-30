import type { InboundCounterpartyKeyRules } from '../../entities/inboundMessage/InboundCounterpartyKeyRules';

export const inboundCounterpartyKeyRulesTestFixture: InboundCounterpartyKeyRules =
  {
    serviceDomains: [
      'service-a.example',
      'service-b.example',
      'service-c.example',
      'service-d.example',
    ],
    portalRelayDomains: ['portal-relay.example'],
    notificationPlatformDomains: [],
    dealNumberSubjectPatterns: [
      /^(?:売り案件\s*No\.?|案件\s*No\.?)\s*(\d+)(?:の交渉に新着メッセージがあります|への実名開示依頼を受け付けました)$/,
      /(?:^|\s)案件\s*No\.?\s*(\d{4,10})/,
    ],
    dealNumberTextPattern: /(?:売り案件\s*No\.?|案件\s*No\.?)\s*(\d+)/g,
    dealCodePattern:
      /(?<![A-Za-z0-9])(?!X[A-Z])[A-Z]{2,4}\d{5,8}(?![A-Za-z0-9])/g,
    platformRoomNoticeSubjectPattern:
      /^【SERVICE-B】.*交渉ルームに新着メッセージがあります$/,
    platformRoomIdTextPattern:
      /(?:交渉ルーム|トークルーム|ルーム)\s*(?:ID\s*[:：]?\s*)?([A-Z]\d{5,8})(?![A-Za-z0-9])/g,
    platformRoomIdBodyPattern:
      /(?:交渉ルーム|トークルーム|ルーム)\s*(?:ID\s*[:：]?\s*)?([A-Z]\d{5,8})(?![A-Za-z0-9])/g,
  };
