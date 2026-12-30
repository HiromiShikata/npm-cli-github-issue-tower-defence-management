import type { InboundMessage } from '../../entities/inboundMessage/InboundMessage';
import {
  candidateSearchTermsOf,
  caseNumberSearchTermsOf,
  counterpartyDomainSearchTermOf,
  isNotificationPlatformSenderOf,
  labeledPlatformIdentifiersOf,
  platformIdentifierTermsOf,
  senderFollowUpSearchTermsOf,
  namedSubjectCounterpartyTermsOf,
  trackerKeyOf,
} from './inboundCandidateSearchTerms';

const messageWith = (overrides: Partial<InboundMessage>): InboundMessage => ({
  messageId: 'message-1',
  channel: 'gmail',
  conversationId: 'thread-1',
  senderAddress: 'sender@example.com',
  senderDisplayName: 'Sample Sender',
  sentAtIso: '2026-12-01T00:00:00Z',
  subject: 'Subject',
  body: '',
  labelIds: [],
  isSentByMailbox: false,
  ...overrides,
});

describe('candidateSearchTermsOf', () => {
  it.each([
    {
      name: 'gmail takes the first subject phone number and ignores the body',
      overrides: {
        subject: 'SMS from 090-1234-5678 and 03 1111 2222',
        body: 'Call 080-9999-0000',
      },
      expected: {
        conversationId: 'thread-1',
        counterpartyTerm: null,
        extraTerm: '09012345678',
      },
    },
    {
      name: 'gmail normalises a +81 subject number to a leading zero',
      overrides: { subject: 'voicemail +81 90 1234 5678' },
      expected: {
        conversationId: 'thread-1',
        counterpartyTerm: null,
        extraTerm: '09012345678',
      },
    },
    {
      name: 'gmail without a subject phone number has no extra term',
      overrides: { subject: 'login notice', body: 'phone 090-1234-5678' },
      expected: {
        conversationId: 'thread-1',
        counterpartyTerm: null,
        extraTerm: null,
      },
    },
    {
      name: 'chat uses the trimmed display name, not a phone number',
      overrides: {
        channel: 'chat' as const,
        conversationId: 'spaces/space-1/threads/thread-1',
        senderDisplayName: '  Taro Sample  ',
        subject: 'call 090-1234-5678',
      },
      expected: {
        conversationId: 'spaces/space-1/threads/thread-1',
        counterpartyTerm: null,
        extraTerm: 'Taro Sample',
      },
    },
    {
      name: 'chat display name of one character has no extra term',
      overrides: {
        channel: 'chat' as const,
        conversationId: 'spaces/space-1/threads/thread-1',
        senderDisplayName: 'T',
      },
      expected: {
        conversationId: 'spaces/space-1/threads/thread-1',
        counterpartyTerm: null,
        extraTerm: null,
      },
    },
    {
      name: 'chat display name equal to the sender address has no extra term',
      overrides: {
        channel: 'chat' as const,
        senderDisplayName: 'sender@example.com',
      },
      expected: {
        conversationId: 'thread-1',
        counterpartyTerm: null,
        extraTerm: null,
      },
    },
    {
      name: 'empty identifiers become null',
      overrides: { conversationId: '', senderAddress: '', subject: '' },
      expected: {
        conversationId: null,
        counterpartyTerm: null,
        extraTerm: null,
      },
    },
  ])('$name', ({ overrides, expected }) => {
    expect(candidateSearchTermsOf(messageWith(overrides))).toEqual(expected);
  });
});

describe('candidateSearchTermsOf counterparty term', () => {
  it.each([
    {
      name: 'extracts the organisation in full-width parentheses after honorific',
      subject:
        '山田太郎様（株式会社サンプル商事）から「秘密保持契約書」の確認依頼が届いています',
      expected: '株式会社サンプル商事',
    },
    {
      name: 'extracts the organisation in ASCII parentheses after honorific',
      subject:
        '山田太郎様(株式会社サンプル商事)から「秘密保持契約書」の確認依頼が届いています',
      expected: '株式会社サンプル商事',
    },
    {
      name: 'extracts the first square-bracketed subject prefix',
      subject: '[Example Service] Filing completed',
      expected: 'Example Service',
    },
    {
      name: 'extracts the first full-width bracketed subject prefix',
      subject: '【Example Service】 Filing completed',
      expected: 'Example Service',
    },
    {
      name: 'keeps a generic four-character label on the general route',
      subject: '【お知らせ】Filing completed',
      expected: 'お知らせ',
    },
    {
      name: 'extracts the first bracketed prefix when both bracket styles appear',
      subject: '【Example Service】 [Another Service] Filing completed',
      expected: 'Example Service',
    },
    {
      name: 'keeps the leading bracketed prefix before a parenthesized organisation',
      subject:
        '[Example Service] 山田太郎様（株式会社サンプル商事）から確認依頼が届いています',
      expected: 'Example Service',
    },
    {
      name: 'trims the bracketed subject prefix',
      subject: '[  Example Service  ] Filing completed',
      expected: 'Example Service',
    },
    {
      name: 'ignores a subject without a bracketed prefix',
      subject: 'Filing completed',
      expected: null,
    },
    {
      name: 'ignores a bracketed prefix that is not at the start',
      subject: 'Filing [Example Service] completed',
      expected: null,
    },
    {
      name: 'ignores a short bracketed prefix',
      subject: '[ ABC ] Filing completed',
      expected: null,
    },
    {
      name: 'ignores a tracker key prefix',
      subject: '[ABC-123] Filing completed',
      expected: null,
    },
    {
      name: 'ignores an empty bracketed prefix',
      subject: '[] Filing completed',
      expected: null,
    },
    { name: 'ignores an empty subject', subject: '', expected: null },
  ])('$name', ({ subject, expected }) => {
    expect(candidateSearchTermsOf(messageWith({ subject }))).toEqual(
      expect.objectContaining({ counterpartyTerm: expected }),
    );
  });
});

describe('namedSubjectCounterpartyTermsOf', () => {
  it.each([
    [
      'a short romanized name before さんから',
      '[ExamplePlatform] QZXさんから連絡がありました',
      ['QZX'],
    ],
    ['a person name before 様より', '山田太郎様よりお返事します', ['山田太郎']],
    ['a person name after 担当の', '担当の佐藤様からご連絡します', ['佐藤']],
    [
      'a corporate name before から',
      '株式会社サンプル商事から確認依頼です',
      ['株式会社サンプル商事'],
    ],
    [
      'a corporate name in a leading bracket',
      '【合同会社テスト】ご利用のお知らせ',
      ['合同会社テスト'],
    ],
    [
      'a corporate name in 様 parentheses',
      '山田太郎様（有限会社サンプル）から確認依頼です',
      ['有限会社サンプル'],
    ],
    [
      'cuts a person name after the last の',
      '株式会社サンプル商事の佐藤様から確認依頼です',
      ['佐藤'],
    ],
    [
      'rejects a role noun after a company name',
      '株式会社サンプル商事の担当者様から連絡',
      [],
    ],
    [
      'keeps a person name after a company name',
      '株式会社サンプル商事の佐藤様から',
      ['佐藤'],
    ],
    ['keeps 阿部 as a person name', '阿部様から受付完了のお知らせ', ['阿部']],
    ['keeps 服部 as a person name', '服部様から受付完了のお知らせ', ['服部']],
    [
      'keeps 佐藤勇人 as a person name',
      '佐藤勇人様から受付完了のお知らせ',
      ['佐藤勇人'],
    ],
    ['keeps a QZX-style handle', 'QZX様から受付完了のお知らせ', ['QZX']],
    ['rejects a name ending in 長', '店長様から受付完了のお知らせ', []],
    ['rejects a name ending in 師', '講師様から受付完了のお知らせ', []],
    ['rejects a name ending in 主', '店主様から受付完了のお知らせ', []],
    ['rejects a name ending in 係', '受付係様から受付完了のお知らせ', []],
    ['rejects a name ending in 側', '相手側様から受付完了のお知らせ', []],
    ['rejects a name ending in 社', '貴社様から受付完了のお知らせ', []],
    ['rejects a name ending in 店', '代理店様から受付完了のお知らせ', []],
    ['rejects 管理人 as a role noun', '管理人様から受付完了のお知らせ', []],
    ['rejects 代理人 as a role noun', '代理人様から受付完了のお知らせ', []],
    ['rejects 本人 as a role noun', '本人様から受付完了のお知らせ', []],
    ['rejects 担当 as a role noun', '担当様から受付完了のお知らせ', []],
    ['rejects オーナー as a role noun', 'オーナー様から受付完了のお知らせ', []],
    ['rejects スタッフ as a role noun', 'スタッフ様から受付完了のお知らせ', []],
    ['rejects アドミン as a role noun', 'アドミン様から受付完了のお知らせ', []],
    [
      'rejects マネージャー as a role noun',
      'マネージャー様から受付完了のお知らせ',
      [],
    ],
    ['rejects サポート as a role noun', 'サポート様から受付完了のお知らせ', []],
    ['rejects チーム as a role noun', 'チーム様から受付完了のお知らせ', []],
    ['rejects センター as a role noun', 'センター様から受付完了のお知らせ', []],
    ['rejects デスク as a role noun', 'デスク様から受付完了のお知らせ', []],
    [
      'rejects アドバイザー as a role noun',
      'アドバイザー様から受付完了のお知らせ',
      [],
    ],
    [
      'rejects エージェント as a role noun',
      'エージェント様から受付完了のお知らせ',
      [],
    ],
    [
      'rejects パートナー as a role noun',
      'パートナー様から受付完了のお知らせ',
      [],
    ],
    ['rejects メンバー as a role noun', 'メンバー様から受付完了のお知らせ', []],
    [
      'rejects クライアント as a role noun',
      'クライアント様から受付完了のお知らせ',
      [],
    ],
    [
      'does not retain a corporate honorific suffix',
      '株式会社サンプル商事様から確認依頼です',
      ['株式会社サンプル商事'],
    ],
    ['a generic heading', '【最新情報】本日のご案内', []],
    ['a bare platform heading', '[ExamplePlatform] Filing completed', []],
    [
      'an addressee without a follow-up marker',
      '架空物産株式会社 様 ご利用明細',
      [],
    ],
    ['a role addressee', 'お客様から受付完了のお知らせ', []],
    ['a role noun ending in 者', '出展者様から受付完了のお知らせ', []],
    ['a role noun ending in 員', '委員様から受付完了のお知らせ', []],
    ['a role noun ending in 客', 'お客様から受付完了のお知らせ', []],
    ['a role noun ending in 先', '取引先様から受付完了のお知らせ', []],
    ['a role noun ending in 局', '事務局様から受付完了のお知らせ', []],
    ['a role noun ending in 皆', '皆様から受付完了のお知らせ', []],
    ['a role noun ending in みな', 'みな様から受付完了のお知らせ', []],
    ['a role noun ending in 当', '担当様から受付完了のお知らせ', []],
    ['a role noun ending in ユーザー', 'ユーザー様から受付完了のお知らせ', []],
    ['a role noun ending in ゲスト', 'ゲスト様から受付完了のお知らせ', []],
    ['a role noun ending in 運営', '運営様から受付完了のお知らせ', []],
    ['a role noun equal to たく', 'たくさんから受付完了のお知らせ', []],
  ])('$0', (_name, subject, expected) => {
    expect(namedSubjectCounterpartyTermsOf(messageWith({ subject }))).toEqual(
      expected,
    );
  });
});

describe('trackerKeyOf', () => {
  it.each([
    ['a first tracker key', '[PROJECTA-374] sample subject', 'PROJECTA-374'],
    ['a second tracker key', '[PROJECTB-44] sample subject', 'PROJECTB-44'],
    [
      'a reply prefix before the key',
      'Re: [PROJECTA-367] sample subject',
      'PROJECTA-367',
    ],
    ['a key without brackets', 'PROJECTA-374 without brackets', null],
    ['a lowercase key', '[hr-374] lowercase', null],
    ['a key without a number', '[ABC] no number', null],
    ['the first of multiple keys', '[A-1] then [B-2]', 'A-1'],
  ])('%s', (_name, subject, expected) => {
    expect(trackerKeyOf(messageWith({ subject }))).toBe(expected);
  });
});

describe('platformIdentifierTermsOf', () => {
  it.each([
    {
      name: 'takes a labeled identifier from the body',
      overrides: { body: 'Talk room ID: 12345678\nPlease reply.' },
      expected: ['12345678'],
    },
    {
      name: 'takes an identifier written after a Japanese label',
      overrides: { body: '取引番号 98765432 の連絡です' },
      expected: ['98765432'],
    },
    {
      name: 'takes an identifier written after a label followed by No',
      overrides: { subject: '(トークルームNo:12345678)', body: 'new message' },
      expected: ['12345678'],
    },
    {
      name: 'takes the numeric last segment of a platform URL',
      overrides: {
        body: 'See https://platform.example/talk_rooms/23456789?tab=1',
      },
      expected: ['23456789'],
    },
    {
      name: 'takes an identifier from the subject as well as the body',
      overrides: { subject: 'Order 34567890 update', body: 'no digits' },
      expected: ['34567890'],
    },
    {
      name: 'ignores phone numbers, amounts and dates without a label',
      overrides: {
        subject: 'Call 090-1234-5678',
        body: 'Amount 150000 yen on 2026-12-22, phone 0312345678',
      },
      expected: [],
    },
    {
      name: 'ignores a phone number even after an identifier-like label',
      overrides: { body: '電話番号 0312345678' },
      expected: [],
    },
    {
      name: 'removes duplicates and keeps at most three terms',
      overrides: {
        body: 'ID 11111111 ID 11111111 ID 22222222 ID 33333333 ID 44444444',
      },
      expected: ['11111111', '22222222', '33333333'],
    },
    {
      name: 'deduplicates a labeled number and its URL before limiting numeric terms',
      overrides: {
        body: '取引番号 11111111 https://platform.example/11111111 予約番号 22222222 https://platform.example/33333333',
      },
      expected: ['11111111', '22222222', '33333333'],
    },
    {
      name: 'keeps an alphanumeric identifier outside the numeric term limit',
      overrides: {
        body: '案件 S10001 取引番号 11111111 https://platform.example/11111111 予約番号 22222222 https://platform.example/33333333',
      },
      expected: ['S10001', '11111111', '22222222', '33333333'],
    },
    {
      name: 'keeps numeric terms when a labeled alphanumeric identifier is present',
      overrides: {
        body: '案件 S10001 取引番号 22222222 予約番号 33333333 https://platform.example/44444444',
      },
      expected: ['S10001', '22222222', '33333333', '44444444'],
    },
    {
      name: 'returns no terms when the notice has no identifier',
      overrides: { body: 'Plain notice text' },
      expected: [],
    },
  ])('$name', ({ overrides, expected }) => {
    expect(platformIdentifierTermsOf(messageWith(overrides))).toEqual(expected);
  });
});

describe('caseNumberSearchTermsOf', () => {
  it.each([
    {
      name: 'extracts a case number from the subject',
      overrides: { subject: '案件No. 12345', body: '' },
      expected: ['12345'],
    },
    {
      name: 'extracts case and negotiation numbers from both fields without duplicates',
      overrides: {
        subject: '案件番号: 12345',
        body: '交渉No.12345 交渉番号 67890',
      },
      expected: ['12345', '67890'],
    },
    {
      name: 'extracts a negotiationId query parameter from a URL',
      overrides: {
        subject: 'Reply received',
        body: 'https://platform.example/deals?source=mail&negotiationId=987654',
      },
      expected: ['987654'],
    },
    {
      name: 'ignores numbers outside the supported length',
      overrides: {
        subject: '案件No. 1234',
        body: '案件番号: 12345678901234567',
      },
      expected: [],
    },
  ])('$name', ({ overrides, expected }) => {
    expect(caseNumberSearchTermsOf(messageWith(overrides))).toEqual(expected);
  });
});

describe('labeled platform identifiers', () => {
  it.each([
    {
      text: '案件ID：S10001 ／ 交渉ルームID：B300001',
      expected: ['S10001', 'B300001'],
    },
    {
      text: 'application number: 1234567890123456',
      expected: ['1234567890123456'],
    },
    {
      text: 'PlatformA 新着メッセージがあります',
      expected: [],
    },
    {
      text: '案件ID：S10001 交渉ルームID：B300001 案件：S10001',
      expected: ['S10001', 'B300001'],
    },
  ])('extracts identifiers from $text', ({ text, expected }) => {
    expect(labeledPlatformIdentifiersOf(text)).toEqual(expected);
  });

  it('includes alphanumeric labeled identifiers in platform identifier terms', () => {
    const terms = platformIdentifierTermsOf(
      messageWith({
        body: 'PlatformA 案件ID：S10001 ／ 交渉ルームID：B300001',
      }),
    );

    expect(terms).toContain('S10001');
  });
});

describe('senderFollowUpSearchTermsOf', () => {
  it.each([
    {
      name: 'display name without a corporate form, with whitespace removed too',
      inbound: messageWith({
        senderAddress: 'relay@example.com',
        senderDisplayName: 'ABCD ハウス',
      }),
      expected: ['relay@example.com', 'ABCD ハウス', 'ABCDハウス'],
    },
    {
      name: 'expanded corporate display name',
      inbound: messageWith({
        senderAddress: 'relay@example.com',
        senderDisplayName: '(株)サンプル商事',
      }),
      expected: ['relay@example.com', '株式会社サンプル商事'],
    },
    {
      name: 'display name equal to the sender address is excluded',
      inbound: messageWith({
        senderAddress: 'relay@example.com',
        senderDisplayName: 'relay@example.com',
      }),
      expected: ['relay@example.com'],
    },
    {
      name: 'display name shorter than 2 characters is excluded',
      inbound: messageWith({
        senderAddress: 'relay@example.com',
        senderDisplayName: 'T',
      }),
      expected: ['relay@example.com'],
    },
    {
      name: 'non-gmail message has no sender follow-up terms',
      inbound: messageWith({
        channel: 'chat',
        senderAddress: 'relay@example.com',
        senderDisplayName: 'ABCD ハウス',
      }),
      expected: [],
    },
  ])('returns terms for $name', ({ inbound, expected }) => {
    expect(senderFollowUpSearchTermsOf(inbound)).toEqual(expected);
  });
});

describe('counterpartyDomainSearchTermOf', () => {
  it.each<{
    name: string;
    senderAddress: string;
    channel: InboundMessage['channel'];
    expected: string | null;
  }>([
    {
      name: 'a company sender domain',
      senderAddress: 'staff@example-partner.test',
      channel: 'gmail',
      expected: 'example-partner.test',
    },
    {
      name: 'a company subdomain is keyed by its full domain',
      senderAddress: 'staff@mail.example-partner.test',
      channel: 'gmail',
      expected: 'mail.example-partner.test',
    },
    {
      name: 'a free-mail domain',
      senderAddress: 'person@gmail.com',
      channel: 'gmail',
      expected: null,
    },
    {
      name: 'a platform domain',
      senderAddress: 'shop@amazon.co.jp',
      channel: 'gmail',
      expected: null,
    },
    {
      name: 'a platform subdomain',
      senderAddress: 'noreply@news.amazon.co.jp',
      channel: 'gmail',
      expected: null,
    },
    {
      name: 'a non-gmail channel',
      senderAddress: 'staff@example-partner.test',
      channel: 'chat',
      expected: null,
    },
    {
      name: 'a sender without an at sign',
      senderAddress: 'no-domain',
      channel: 'gmail',
      expected: null,
    },
  ])('returns $expected for $name', ({ senderAddress, channel, expected }) => {
    expect(
      counterpartyDomainSearchTermOf(messageWith({ senderAddress, channel })),
    ).toBe(expected);
  });
});

describe('counterpartyDomainSearchTermOf with the mailbox own domains', () => {
  it.each<{
    name: string;
    senderAddress: string;
    ownDomains: readonly string[];
    expected: string | null;
  }>([
    {
      name: 'the own company domain is not a counterparty key',
      senderAddress: 'shikata@own-company.test',
      ownDomains: ['own-company.test'],
      expected: null,
    },
    {
      name: 'a subdomain of the own company domain is not a counterparty key',
      senderAddress: 'group@mail.own-company.test',
      ownDomains: ['own-company.test'],
      expected: null,
    },
    {
      name: 'another company domain stays a counterparty key',
      senderAddress: 'staff@example-partner.test',
      ownDomains: ['own-company.test'],
      expected: 'example-partner.test',
    },
  ])(
    'returns $expected when $name',
    ({ senderAddress, ownDomains, expected }) => {
      expect(
        counterpartyDomainSearchTermOf(
          messageWith({ senderAddress, channel: 'gmail' }),
          ownDomains,
        ),
      ).toBe(expected);
    },
  );
});

describe('counterpartyDomainSearchTermOf with configured notification platform domains', () => {
  it.each([
    {
      name: 'a configured notification platform domain',
      senderAddress: 'notification@platform.example',
      configuredPlatformDomains: ['platform.example'],
      expected: null,
    },
    {
      name: 'a subdomain of a configured notification platform domain',
      senderAddress: 'notification@alerts.platform.example',
      configuredPlatformDomains: ['platform.example'],
      expected: null,
    },
    {
      name: 'a domain not in the configured notification platforms',
      senderAddress: 'staff@example-partner.test',
      configuredPlatformDomains: ['platform.example'],
      expected: 'example-partner.test',
    },
    {
      name: 'a fictional platform domain without configuration remains a counterparty key',
      senderAddress: 'notification@service.example',
      configuredPlatformDomains: [],
      expected: 'service.example',
    },
  ])(
    'returns $expected for $name',
    ({ senderAddress, configuredPlatformDomains, expected }) => {
      expect(
        counterpartyDomainSearchTermOf(
          messageWith({ senderAddress, channel: 'gmail' }),
          [],
          configuredPlatformDomains,
        ),
      ).toBe(expected);
    },
  );
});

describe('isNotificationPlatformSenderOf', () => {
  it.each<{ name: string; senderAddress: string; expected: boolean }>([
    {
      name: 'a notification platform sender address',
      senderAddress: 'notification@github.com',
      expected: true,
    },
    {
      name: 'a notification platform sender subdomain',
      senderAddress: 'noreply@news.amazon.co.jp',
      expected: true,
    },
    {
      name: 'a free-mail sender',
      senderAddress: 'person@gmail.com',
      expected: false,
    },
    {
      name: 'a company sender',
      senderAddress: 'staff@example-partner.test',
      expected: false,
    },
  ])('returns $expected for $name', ({ senderAddress, expected }) => {
    expect(
      isNotificationPlatformSenderOf(
        messageWith({ senderAddress, channel: 'gmail' }),
      ),
    ).toBe(expected);
  });

  it.each<{
    name: string;
    senderAddress: string;
    configuredPlatformDomains?: readonly string[];
    expected: boolean;
  }>([
    {
      name: 'a configured notification platform sender address',
      senderAddress: 'notification@platform.example',
      configuredPlatformDomains: ['platform.example'],
      expected: true,
    },
    {
      name: 'a configured notification platform sender subdomain',
      senderAddress: 'noreply@alerts.platform.example',
      configuredPlatformDomains: ['platform.example'],
      expected: true,
    },
    {
      name: 'a configured notification platform sender without the value',
      senderAddress: 'noreply@alerts.platform.example',
      expected: false,
    },
  ])(
    'returns $expected for $name',
    ({ senderAddress, configuredPlatformDomains, expected }) => {
      expect(
        isNotificationPlatformSenderOf(
          messageWith({ senderAddress, channel: 'gmail' }),
          configuredPlatformDomains,
        ),
      ).toBe(expected);
    },
  );
});
