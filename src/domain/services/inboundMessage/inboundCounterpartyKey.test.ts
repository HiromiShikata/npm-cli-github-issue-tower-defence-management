import type { InboundMessage } from '../../entities/inboundMessage/InboundMessage';
import type { InboundTaskText } from '../../entities/inboundMessage/InboundTaskText';
import {
  organizationLabelOfDomain,
  counterpartyKeysInRecordText,
  counterpartyKeysOfInboundMessage,
  counterpartyRecordCandidatesOf,
  counterpartyRecordOwnerIssueUrls,
  recipientAddressesInSendRecordText,
  isReceivedMailDescriptionLine,
  isInboundTaskTextMentioningCounterparty,
} from './inboundCounterpartyKey';
import type { CounterpartyKey } from './inboundCounterpartyKey';
import { EMPTY_INBOUND_COUNTERPARTY_KEY_RULES } from '../../entities/inboundMessage/InboundCounterpartyKeyRules';
import { inboundCounterpartyKeyRulesTestFixture } from './inboundCounterpartyKeyRules.testFixture';

const ownDomains = ['own-mailbox.example'];
const receiptTime = '2026-12-24T08:00:00Z';

const message = (overrides: Partial<InboundMessage> = {}): InboundMessage => ({
  messageId: 'message0000000001',
  channel: 'gmail',
  conversationId: 'thread0000000001',
  senderAddress: 'sender@company.example',
  senderDisplayName: null,
  sentAtIso: receiptTime,
  subject: 'Reply',
  body: 'Reply body',
  labelIds: [],
  isSentByMailbox: false,
  ...overrides,
});

const task = (
  issueNumber: string,
  recordedAtIso: string,
  key: CounterpartyKey,
) => ({
  issueUrl: `https://github.com/example/tasks/issues/${issueNumber}`,
  recordedCounterpartyKeys: [{ key, recordedAtIso }],
});

describe('counterparty keys of inbound messages', () => {
  it.each([
    {
      name: 'fixture service domain is excluded',
      senderAddress: 'sender@service-a.example',
      rules: inboundCounterpartyKeyRulesTestFixture,
      expected: [],
    },
    {
      name: 'empty rules keep a non-business service-domain key',
      senderAddress: 'sender@service-a.example',
      rules: EMPTY_INBOUND_COUNTERPARTY_KEY_RULES,
      expected: [{ kind: 'emailDomain' as const, value: 'service-a.example' }],
    },
    {
      name: 'fixture portal relay rules extract the company name',
      senderAddress: 'reply@portal-relay.example',
      subject:
        '【ポータル】株式会社サンプルＡ（サンプル）からのお問い合わせの返信',
      rules: inboundCounterpartyKeyRulesTestFixture,
      expected: [{ kind: 'companyName' as const, value: 'サンプルA' }],
    },
    {
      name: 'empty rules keep a portal relay domain key',
      senderAddress: 'reply@portal-relay.example',
      subject:
        '【ポータル】株式会社サンプルＡ（サンプル）からのお問い合わせの返信',
      rules: EMPTY_INBOUND_COUNTERPARTY_KEY_RULES,
      expected: [
        { kind: 'emailDomain' as const, value: 'portal-relay.example' },
        { kind: 'companyName' as const, value: 'サンプルA' },
      ],
    },
    {
      name: 'empty rules do not extract a deal number',
      subject: '売り案件No. 80011の交渉に新着メッセージがあります',
      rules: EMPTY_INBOUND_COUNTERPARTY_KEY_RULES,
      expected: [{ kind: 'emailDomain' as const, value: 'company.example' }],
    },
    {
      name: 'fixture rules extract one deal number',
      subject: '売り案件No. 80011の交渉に新着メッセージがあります',
      rules: inboundCounterpartyKeyRulesTestFixture,
      expected: [
        { kind: 'emailDomain' as const, value: 'company.example' },
        { kind: 'platformDealNumber' as const, value: '80011' },
      ],
    },
  ])(
    '$name',
    ({
      senderAddress = 'sender@company.example',
      subject = 'Reply',
      rules,
      expected,
    }) => {
      expect(
        counterpartyKeysOfInboundMessage(
          message({ senderAddress, subject }),
          ownDomains,
          rules,
        ),
      ).toEqual(expected);
    },
  );

  it.each(['様', '御中', 'さま', '殿', 'さん', '氏', 'ご担当者'])(
    'does not treat an honorific or addressee word as a company: %s',
    (word) => {
      expect(
        counterpartyKeysOfInboundMessage(
          message({ subject: word }),
          ownDomains,
          inboundCounterpartyKeyRulesTestFixture,
        ),
      ).not.toContainEqual({ kind: 'companyName', value: word });
    },
  );

  it.each(['様', '御中', 'さま', '殿', 'さん', '氏', 'ご担当者'])(
    'does not treat an honorific or addressee word as a company in records: %s',
    (word) => {
      expect(
        counterpartyKeysInRecordText(
          word,
          ownDomains,
          inboundCounterpartyKeyRulesTestFixture,
        ),
      ).not.toContainEqual({
        kind: 'companyName',
        value: word,
      });
    },
  );

  it.each([
    {
      name: 'drops a subject company addressed by the body salutation',
      subject:
        'Re: 【見本ダイレクト 担当】お問い合わせありがとうございます（見本工房株式会社様）',
      body: '見本工房株式会社 山田花子 様\nお問い合わせの件です',
      expected: [],
    },
    {
      name: 'keeps a subject company not named by the body salutation',
      subject: 'Re: 【見本商事株式会社様】ご提案',
      body: '見本工房株式会社 山田花子 様\nご提案をお送りします',
      expected: ['見本商事'],
    },
    {
      name: 'keeps a subject company without a body salutation',
      subject: 'Re: 【見本工房株式会社様】ご提案',
      body: '本文のみです\n見本工房株式会社について',
      expected: ['見本工房'],
    },
    {
      name: 'drops a subject company addressed by a prefix-form body salutation',
      subject: 'Re: ご提案（株式会社見本工房様）',
      body: '株式会社見本工房 山田花子 様\nご提案をお送りします',
      expected: [],
    },
    {
      name: 'ignores a quoted salutation',
      subject: 'Re: 【見本工房株式会社様】ご提案',
      body: '> 見本工房株式会社 山田花子 様\n本文のみです',
      expected: ['見本工房'],
    },
    {
      name: 'recognizes a salutation split over two lines',
      subject: 'Re: 【見本工房株式会社様】ご提案',
      body: '見本工房株式会社\n山田花子 様\n本文です',
      expected: [],
    },
  ])('$name', ({ subject, body, expected }) => {
    expect(
      counterpartyKeysOfInboundMessage(
        message({ subject, body }),
        ownDomains,
        inboundCounterpartyKeyRulesTestFixture,
      )
        .filter((key) => key.kind === 'companyName')
        .map((key) => key.value),
    ).toEqual(expected);
  });

  it.each([
    '見本製作株式会社 山田様からご連絡',
    '見本製作株式会社 山田 予約確認',
    '見本製作株式会社 山田とのお打ち合わせ',
  ])(
    'does not treat a person after a suffix company form as a company: %s',
    (subject) => {
      expect(
        counterpartyKeysOfInboundMessage(
          message({ subject }),
          ownDomains,
          inboundCounterpartyKeyRulesTestFixture,
        ),
      ).not.toContainEqual({ kind: 'companyName', value: '山田' });
      expect(
        counterpartyKeysOfInboundMessage(
          message({ subject }),
          ownDomains,
          inboundCounterpartyKeyRulesTestFixture,
        ),
      ).not.toContainEqual({ kind: 'companyName', value: '山田様' });
    },
  );

  it.each([
    '本日は株式会社 見本商事へのお問い合わせ',
    'から株式会社 見本商事へのお問い合わせ',
  ])(
    'keeps a company after a particle before the corporate form: %s',
    (subject) => {
      expect(
        counterpartyKeysOfInboundMessage(
          message({ subject }),
          ownDomains,
          inboundCounterpartyKeyRulesTestFixture,
        ),
      ).toContainEqual({ kind: 'companyName', value: '見本商事' });
    },
  );

  it('extracts only the keys specified for eligible Gmail notices', () => {
    const cases: {
      name: string;
      input: Partial<InboundMessage>;
      expected: CounterpartyKey[];
    }[] = [
      {
        name: 'ordinary sender domain',
        input: {},
        expected: [{ kind: 'emailDomain', value: 'company.example' }],
      },
      {
        name: 'SERVICE-A deal notice',
        input: {
          subject: '売り案件No. 12345の交渉に新着メッセージがあります',
        },
        expected: [
          { kind: 'emailDomain', value: 'company.example' },
          { kind: 'platformDealNumber', value: '12345' },
        ],
      },
      {
        name: 'SERVICE-B room notice',
        input: {
          subject: '【SERVICE-B】2件の交渉ルームに新着メッセージがあります',
          body: '交渉ルーム B000001',
        },
        expected: [
          { kind: 'emailDomain', value: 'company.example' },
          { kind: 'platformRoomId', value: 'B000001' },
        ],
      },
      {
        name: 'voicemail notice',
        input: { subject: '留守電のお知らせ (09012345678)' },
        expected: [
          { kind: 'emailDomain', value: 'company.example' },
          { kind: 'callerPhoneNumber', value: '09012345678' },
        ],
      },
      {
        name: 'non-notice subject with deal number',
        input: { subject: '売り案件No. 12345について' },
        expected: [{ kind: 'emailDomain', value: 'company.example' }],
      },
      {
        name: 'non-call subject with phone number',
        input: { subject: '通常のお問い合わせ (09012345678)' },
        expected: [{ kind: 'emailDomain', value: 'company.example' }],
      },
      {
        name: 'non-Gmail channel',
        input: { channel: 'slack' },
        expected: [],
      },
      {
        name: 'excluded sender domains',
        input: { senderAddress: 'person@gmail.com' },
        expected: [{ kind: 'emailAddress', value: 'person@gmail.com' }],
      },
      {
        name: 'own mailbox sender',
        input: {
          senderAddress: 'person@own-mailbox.example',
        },
        expected: [],
      },
      {
        name: 'mailbox-sent message',
        input: { isSentByMailbox: true },
        expected: [],
      },
    ];

    for (const testCase of cases) {
      expect(
        counterpartyKeysOfInboundMessage(
          message(testCase.input),
          ownDomains,
          inboundCounterpartyKeyRulesTestFixture,
        ),
      ).toEqual(testCase.expected);
    }
  });

  it.each([
    {
      name: 'adds a subject deal code from an ordinary sender',
      input: { subject: 'Inquiry (AB012345 / printing)' },
      expected: { kind: 'dealCode', value: 'AB012345' },
    },
    {
      name: 'adds a subject deal code from a role sender',
      input: {
        senderAddress: 'info@company.example',
        subject: 'Inquiry (CD12345678 / housing)',
      },
      expected: { kind: 'dealCode', value: 'CD12345678' },
    },
    {
      name: 'adds a subject deal code from a bulk sender',
      input: {
        senderAddress: 'newsletter@company.example',
        subject: 'Inquiry (EF54321 / listing)',
      },
      expected: { kind: 'dealCode', value: 'EF54321' },
    },
    {
      name: 'does not add a body-only deal code',
      input: { subject: 'Reply', body: 'AB012345' },
      expected: undefined,
    },
    {
      name: 'does not add a deal code from a mailbox-sent message',
      input: {
        isSentByMailbox: true,
        subject: 'Inquiry (GH012345 / printing)',
      },
      expected: undefined,
    },
  ])('$name', ({ input, expected }) => {
    const keys = counterpartyKeysOfInboundMessage(
      message(input),
      ownDomains,
      inboundCounterpartyKeyRulesTestFixture,
    );
    if (expected === undefined)
      expect(keys.some((key) => key.kind === 'dealCode')).toBe(false);
    else expect(keys).toContainEqual(expected);
  });

  it('extracts all supported deal-number forms and excludes portal relay domains', () => {
    const dealSubjects = [
      '案件No.80011の交渉に新着メッセージがあります',
      '案件 No.80011の交渉に新着メッセージがあります',
      '案件 No. 80011の交渉に新着メッセージがあります',
      '売り案件No.80011の交渉に新着メッセージがあります',
    ];
    for (const subject of dealSubjects)
      expect(
        counterpartyKeysOfInboundMessage(
          message({ subject }),
          ownDomains,
          inboundCounterpartyKeyRulesTestFixture,
        ),
      ).toContainEqual({ kind: 'platformDealNumber', value: '80011' });

    expect(
      counterpartyKeysOfInboundMessage(
        message({ senderAddress: 'reply@portal-relay.example' }),
        ownDomains,
        inboundCounterpartyKeyRulesTestFixture,
      ),
    ).not.toContainEqual({
      kind: 'emailDomain',
      value: 'portal-relay.example',
    });
    expect(
      counterpartyKeysInRecordText(
        'Form: https://portal-relay.example/contact',
        ownDomains,
        inboundCounterpartyKeyRulesTestFixture,
      ),
    ).not.toContainEqual({
      kind: 'emailDomain',
      value: 'portal-relay.example',
    });
  });

  it('uses exact role sender addresses and excludes bulk sender addresses', () => {
    const cases: {
      senderAddress: string;
      hasSenderUnsubscribeHeader?: true;
      threadHeaders?: InboundMessage['threadHeaders'];
      expected: CounterpartyKey[];
    }[] = [
      {
        senderAddress: 'newsletter@manufacturer.example',
        hasSenderUnsubscribeHeader: true,
        expected: [],
      },
      {
        senderAddress: 'contact@example.org',
        threadHeaders: 'replyHeader',
        expected: [{ kind: 'emailAddress', value: 'contact@example.org' }],
      },
      {
        senderAddress: 'token@bank.example.net',
        expected: [],
      },
      {
        senderAddress: 'notification@service-c.example',
        expected: [],
      },
    ];
    for (const testCase of cases) {
      expect(
        counterpartyKeysOfInboundMessage(
          message({
            senderAddress: testCase.senderAddress,
            hasSenderUnsubscribeHeader: testCase.hasSenderUnsubscribeHeader,
            threadHeaders: testCase.threadHeaders,
          }),
          ownDomains,
          inboundCounterpartyKeyRulesTestFixture,
        ).filter(
          (key) => key.kind === 'emailAddress' || key.kind === 'emailDomain',
        ),
      ).toEqual(testCase.expected);
    }
    expect(
      counterpartyKeysOfInboundMessage(
        message({
          senderAddress: 'person@example.jp',
          hasSenderUnsubscribeHeader: true,
        }),
        ownDomains,
        inboundCounterpartyKeyRulesTestFixture,
      ).filter(
        (key) => key.kind === 'emailAddress' || key.kind === 'emailDomain',
      ),
    ).toEqual([]);
    expect(
      counterpartyKeysOfInboundMessage(
        message({ senderAddress: 'kijima@example.jp' }),
        ownDomains,
        inboundCounterpartyKeyRulesTestFixture,
      ),
    ).toEqual([{ kind: 'emailDomain', value: 'example.jp' }]);
  });

  it('recognizes every listed role-sender form while retaining a personal sender domain', () => {
    const cases: {
      senderAddress: string;
      threadHeaders?: InboundMessage['threadHeaders'];
      expected: CounterpartyKey[];
    }[] = [
      { senderAddress: 'noreply.x@service.example', expected: [] },
      { senderAddress: 'no_reply@service.example', expected: [] },
      {
        senderAddress: 'info.jp@service.example',
        threadHeaders: 'replyHeader',
        expected: [{ kind: 'emailAddress', value: 'info.jp@service.example' }],
      },
      { senderAddress: 'newsletter+abc@service.example', expected: [] },
      {
        senderAddress: 'marketing@service.example',
        threadHeaders: 'replyHeader',
        expected: [
          { kind: 'emailAddress', value: 'marketing@service.example' },
        ],
      },
      { senderAddress: 'no-reply@service.example', expected: [] },
    ];
    for (const { senderAddress, threadHeaders, expected } of cases)
      expect(
        counterpartyKeysOfInboundMessage(
          message({ senderAddress, threadHeaders }),
          ownDomains,
          inboundCounterpartyKeyRulesTestFixture,
        ),
      ).toEqual(expected);

    expect(
      counterpartyKeysOfInboundMessage(
        message({ senderAddress: 'hanako@client-a.example' }),
        ownDomains,
        inboundCounterpartyKeyRulesTestFixture,
      ),
    ).toEqual([{ kind: 'emailDomain', value: 'client-a.example' }]);
    expect(
      counterpartyKeysOfInboundMessage(
        message({
          senderAddress: 'contact@example.org',
          threadHeaders: 'noReplyHeader',
        }),
        ownDomains,
        inboundCounterpartyKeyRulesTestFixture,
      ).filter(
        (key) => key.kind === 'emailAddress' || key.kind === 'emailDomain',
      ),
    ).toEqual([]);
  });

  it('extracts deal numbers with a space after 案件No in records and subjects', () => {
    for (const text of [
      '案件No 80012',
      '案件No.80012',
      '売り案件 No 80012',
      '売り案件No.80012',
    ])
      expect(
        counterpartyKeysInRecordText(
          text,
          ownDomains,
          inboundCounterpartyKeyRulesTestFixture,
        ),
      ).toContainEqual({
        kind: 'platformDealNumber',
        value: '80012',
      });

    expect(
      counterpartyKeysOfInboundMessage(
        message({
          subject: '売り案件No.80012への実名開示依頼を受け付けました',
        }),
        ownDomains,
        inboundCounterpartyKeyRulesTestFixture,
      ),
    ).toContainEqual({ kind: 'platformDealNumber', value: '80012' });
  });

  it('matches a portal relay reply to the company in its subject', () => {
    const portalReply = message({
      senderAddress: 'reply@portal-relay.example',
      subject:
        '【ポータル】株式会社サンプルＡ（サンプル）からのお問い合わせの返信',
    });
    expect(
      counterpartyKeysOfInboundMessage(
        portalReply,
        ownDomains,
        inboundCounterpartyKeyRulesTestFixture,
      ),
    ).toEqual([{ kind: 'companyName', value: 'サンプルA' }]);
    expect(
      counterpartyRecordOwnerIssueUrls(
        portalReply,
        [
          {
            issueUrl: 'https://github.com/example/tasks/issues/93',
            recordedCounterpartyKeys: [
              {
                key: { kind: 'companyName', value: 'サンプルA' },
                recordedAtIso: '2026-12-24T07:00:00Z',
              },
            ],
          },
        ],
        ownDomains,
        inboundCounterpartyKeyRulesTestFixture,
      ),
    ).toEqual(['https://github.com/example/tasks/issues/93']);
  });

  it('uses the whole portal subject when the closing bracket is absent and removes half-width parentheses', () => {
    expect(
      counterpartyKeysOfInboundMessage(
        message({
          senderAddress: 'reply@portal-relay.example',
          subject: '株式会社サンプルＡ (サンプル)からのお問い合わせ',
        }),
        ownDomains,
        inboundCounterpartyKeyRulesTestFixture,
      ),
    ).toEqual([{ kind: 'companyName', value: 'サンプルA' }]);
  });

  it.each([
    {
      name: 'bulk sender',
      input: {
        senderAddress: 'updates@bulk.example',
        hasSenderUnsubscribeHeader: true,
      },
    },
    {
      name: 'automatic sender',
      input: { senderAddress: 'Notification+case@service.example' },
    },
    {
      name: 'mailing group relay',
      input: {
        senderAddress: 'group@lists.example',
        senderDisplayName: 'Card Webmaster via Shop Contact',
      },
    },
    {
      name: 'marketplace automatic sender domain',
      input: { senderAddress: 'lead@service-d.example' },
    },
  ])('$name yields no address or domain key', ({ input }) => {
    expect(
      counterpartyKeysOfInboundMessage(
        message(input),
        ownDomains,
        inboundCounterpartyKeyRulesTestFixture,
      ).filter(
        (key) => key.kind === 'emailAddress' || key.kind === 'emailDomain',
      ),
    ).toEqual([]);
  });

  it('does not make bulk, automatic, relayed, or marketplace senders owners or candidates', () => {
    const cases = [
      {
        name: 'bulk sender',
        input: message({
          senderAddress: 'updates@bulk.example',
          hasSenderUnsubscribeHeader: true,
        }),
        keys: [
          { kind: 'emailAddress' as const, value: 'updates@bulk.example' },
          { kind: 'emailDomain' as const, value: 'bulk.example' },
        ],
      },
      {
        name: 'automatic sender',
        input: message({ senderAddress: 'notification@service.example' }),
        keys: [
          {
            kind: 'emailAddress' as const,
            value: 'notification@service.example',
          },
          { kind: 'emailDomain' as const, value: 'service.example' },
        ],
      },
      {
        name: 'mailing group relay',
        input: message({
          senderAddress: 'group@lists.example',
          senderDisplayName: 'noreply via Shop Accounting',
        }),
        keys: [
          { kind: 'emailAddress' as const, value: 'group@lists.example' },
          { kind: 'emailDomain' as const, value: 'lists.example' },
        ],
      },
      {
        name: 'marketplace automatic sender domain',
        input: message({ senderAddress: 'lead@service-d.example' }),
        keys: [
          { kind: 'emailAddress' as const, value: 'lead@service-d.example' },
          { kind: 'emailDomain' as const, value: 'service-d.example' },
        ],
      },
    ];

    for (const testCase of cases) {
      const tasks = testCase.keys.map((key, index) => ({
        ...task(String(200 + index), '2026-12-24T07:00:00Z', key),
        recordedCounterpartyKeys: [
          {
            key,
            recordedAtIso: '2026-12-24T07:00:00Z',
            recipientAddress: testCase.input.senderAddress,
          },
        ],
      }));
      expect({
        name: testCase.name,
        owners: counterpartyRecordOwnerIssueUrls(
          testCase.input,
          tasks,
          ownDomains,
          inboundCounterpartyKeyRulesTestFixture,
        ),
        candidates: counterpartyRecordCandidatesOf(
          testCase.input,
          tasks,
          ownDomains,
          inboundCounterpartyKeyRulesTestFixture,
        ),
      }).toEqual({ name: testCase.name, owners: [], candidates: [] });
    }
  });

  it('does not treat a preceding person name as a corporate prefix', () => {
    const cases = [
      {
        text: '予約が完了しました: 見本製作株式会社 山田とのお打ち合わせ',
        expected: [],
      },
      { text: '株式会社見本商事の件', expected: ['見本商事'] },
      { text: '見本製作株式会社の件', expected: ['見本製作'] },
    ];

    for (const testCase of cases) {
      expect(
        counterpartyKeysOfInboundMessage(
          message({ subject: testCase.text }),
          ownDomains,
          inboundCounterpartyKeyRulesTestFixture,
        )
          .filter((key) => key.kind === 'companyName')
          .map((key) => key.value),
      ).toEqual(testCase.expected);
      expect(
        counterpartyKeysInRecordText(
          testCase.text,
          ownDomains,
          inboundCounterpartyKeyRulesTestFixture,
        )
          .filter((key) => key.kind === 'companyName')
          .map((key) => key.value),
      ).toEqual(testCase.expected);
    }
  });
});

describe('counterparty keys in record text', () => {
  it.each([
    {
      name: 'deal number wording',
      text: '売り案件No. 80011の交渉記録',
      expected: { kind: 'platformDealNumber' as const, value: '80011' },
    },
    {
      name: 'room wording',
      text: '交渉ルーム B000001の記録',
      expected: { kind: 'platformRoomId' as const, value: 'B000001' },
    },
    {
      name: 'deal code shape',
      text: 'SERVICE-A の案件コード AB012345',
      expected: { kind: 'dealCode' as const, value: 'AB012345' },
    },
  ])(
    'extracts $name from record text with fixture rules and not with empty rules',
    ({ text, expected }) => {
      expect(
        counterpartyKeysInRecordText(
          text,
          ownDomains,
          inboundCounterpartyKeyRulesTestFixture,
        ),
      ).toContainEqual(expected);
      expect(
        counterpartyKeysInRecordText(
          text,
          ownDomains,
          EMPTY_INBOUND_COUNTERPARTY_KEY_RULES,
        ),
      ).not.toContainEqual(expected);
    },
  );

  it.each([
    '見本製作株式会社 山田様からご連絡',
    '見本製作株式会社 山田 予約確認',
    '見本製作株式会社 山田とのお打ち合わせ',
  ])(
    'does not treat a person after a suffix company form as a company in records: %s',
    (text) => {
      expect(
        counterpartyKeysInRecordText(
          text,
          ownDomains,
          inboundCounterpartyKeyRulesTestFixture,
        ),
      ).not.toContainEqual({ kind: 'companyName', value: '山田' });
      expect(
        counterpartyKeysInRecordText(
          text,
          ownDomains,
          inboundCounterpartyKeyRulesTestFixture,
        ),
      ).not.toContainEqual({ kind: 'companyName', value: '山田様' });
    },
  );

  it.each([
    '本日は株式会社 見本商事へのお問い合わせ',
    'から株式会社 見本商事へのお問い合わせ',
  ])(
    'keeps a company after a particle before the corporate form in records: %s',
    (text) => {
      expect(
        counterpartyKeysInRecordText(
          text,
          ownDomains,
          inboundCounterpartyKeyRulesTestFixture,
        ),
      ).toContainEqual({
        kind: 'companyName',
        value: '見本商事',
      });
    },
  );
  it('keeps destinations when send records also describe received mail', () => {
    const cases: { line: string; expected: CounterpartyKey[] }[] = [
      {
        line: '2026-12-01T10:00:00Z 宛先は taro@client-a.example、CC は ours@own-mailbox.example です。件名は「Re: 見積もり」で送りました。',
        expected: [{ kind: 'emailDomain', value: 'client-a.example' }],
      },
      {
        line: '- 送った文面: 宛先 taro@client-a.example、件名「見積もりの件」 2026-12-01T10:00:00Z',
        expected: [{ kind: 'emailDomain', value: 'client-a.example' }],
      },
      {
        line: '2026-12-01T10:00:00Z に taro@client-a.example へ送った「お願い」があります。同社からの返事は届いていません',
        expected: [{ kind: 'emailDomain', value: 'client-a.example' }],
      },
      {
        line: '2026-12-01T10:00:00Z taro@client-a.example に送信済み。返信を受信したら進める',
        expected: [{ kind: 'emailDomain', value: 'client-a.example' }],
      },
      {
        line: '2026-12-01T10:00:00Z 株式会社サンプル商事へ送信した。返事を受信したら進める',
        expected: [{ kind: 'companyName', value: 'サンプル商事' }],
      },
    ];

    for (const testCase of cases) {
      expect(isReceivedMailDescriptionLine(testCase.line)).toBe(false);
      expect(
        counterpartyKeysInRecordText(
          testCase.line,
          ownDomains,
          inboundCounterpartyKeyRulesTestFixture,
        ),
      ).toEqual(testCase.expected);
    }
  });

  it('recognizes labelled destinations beside received-mail wording', () => {
    const cases: { line: string; expected: CounterpartyKey[] }[] = [
      {
        line: '- 宛先は `taro@client-a.example` 、CC は ours@own-mailbox.example 、件名は「Re: 見積もり」です',
        expected: [{ kind: 'emailDomain', value: 'client-a.example' }],
      },
      {
        line: '同社から通知が届いたため、署名にある taro@client-a.example へ、同じスレッドの返信として送りました。',
        expected: [{ kind: 'emailDomain', value: 'client-a.example' }],
      },
      {
        line: '| 宛先 | taro@client-a.example | 件名 | 見積もり |',
        expected: [{ kind: 'emailDomain', value: 'client-a.example' }],
      },
      {
        line: 'Gmail で to:taro@client-a.example を検索、受信0件',
        expected: [],
      },
    ];

    for (const testCase of cases)
      expect(
        counterpartyKeysInRecordText(
          testCase.line,
          ownDomains,
          inboundCounterpartyKeyRulesTestFixture,
        ),
      ).toEqual(testCase.expected);
  });

  it('rejects received descriptions without a destination send context', () => {
    const cases: { line: string; expected: CounterpartyKey[] }[] = [
      {
        line: '> 宛先: taro@client-a.example',
        expected: [],
      },
      {
        line: '差出人: taro@client-a.example 宛先: ours@own-mailbox.example',
        expected: [],
      },
      {
        line: '2026-12-01T10:00:00Z 受信: taro@client-a.example からの見積もり依頼',
        expected: [],
      },
      {
        line: 'Gmail を「to:taro@client-a.example」で検索し、受信は 0 件',
        expected: [],
      },
      {
        line: 'taro@client-a.example に届いた通知',
        expected: [],
      },
      {
        line: '件名: 「株式会社サンプル商事」からの返事',
        expected: [],
      },
      {
        line: '2026-12-01T10:00:00Z > taro@client-a.example',
        expected: [],
      },
    ];

    for (const testCase of cases) {
      expect(isReceivedMailDescriptionLine(testCase.line)).toBe(true);
      expect(
        counterpartyKeysInRecordText(
          testCase.line,
          ownDomains,
          inboundCounterpartyKeyRulesTestFixture,
        ),
      ).toEqual(testCase.expected);
    }
  });

  it('filters received-notice descriptions by each rule for every key type', () => {
    const cases: { text: string; expected: CounterpartyKey[] }[] = [
      {
        text: '2026-12-01T10:00:00Z From: Taro <taro@client-a.example>',
        expected: [],
      },
      {
        text: '2026-12-01T10:00:00Z > TEL: 03-1234-5678',
        expected: [],
      },
      {
        text: '2026-12-01T10:00:00Z taro@client-a.example からのメール',
        expected: [],
      },
      {
        text: '2026-12-01T10:00:00Z 株式会社サンプルのメールを受信',
        expected: [],
      },
      {
        text: '2026-12-01T10:00:00Z 宛先: taro@client-a.example に見積もりを送信',
        expected: [{ kind: 'emailDomain', value: 'client-a.example' }],
      },
      {
        text: '2026-12-01T10:00:00Z 受信: 案件No 80012',
        expected: [{ kind: 'platformDealNumber', value: '80012' }],
      },
      { text: '受信: hanako@client-a.example', expected: [] },
      { text: '受信: https://client-a.example/form', expected: [] },
      { text: '受信: 03-1234-5678', expected: [] },
      { text: '受信: 株式会社サンプル', expected: [] },
      { text: '> hanako@client-a.example', expected: [] },
      { text: '> https://client-a.example/form', expected: [] },
      { text: '> 03-1234-5678', expected: [] },
      { text: '> 株式会社サンプル', expected: [] },
      { text: 'From: hanako@client-a.example', expected: [] },
      { text: 'Sender: https://client-a.example/form', expected: [] },
      { text: 'Received 03-1234-5678', expected: [] },
      { text: '送信元: 株式会社サンプル', expected: [] },
      { text: 'hanako@client-a.example からのメール', expected: [] },
      { text: 'https://client-a.example/form より届いた', expected: [] },
      { text: '03-1234-5678 の返信', expected: [] },
      { text: '株式会社サンプル（担当）からの返信', expected: [] },
    ];
    for (const testCase of cases)
      expect(
        counterpartyKeysInRecordText(
          testCase.text,
          [],
          inboundCounterpartyKeyRulesTestFixture,
        ),
      ).toEqual(testCase.expected);
  });

  it('keeps send lines and deal numbers while filtering received lines', () => {
    const cases: { text: string; expected: CounterpartyKey[] }[] = [
      {
        text: '宛先: hanako@client-a.example に送信',
        expected: [{ kind: 'emailDomain', value: 'client-a.example' }],
      },
      {
        text: '送信先: https://client-a.example/form',
        expected: [{ kind: 'emailDomain', value: 'client-a.example' }],
      },
      {
        text: 'To: hanako@client-a.example',
        expected: [{ kind: 'emailDomain', value: 'client-a.example' }],
      },
      {
        text: '受信: 案件No 80012',
        expected: [{ kind: 'platformDealNumber', value: '80012' }],
      },
    ];
    for (const testCase of cases)
      expect(
        counterpartyKeysInRecordText(
          testCase.text,
          [],
          inboundCounterpartyKeyRulesTestFixture,
        ),
      ).toEqual(testCase.expected);
  });

  it('extracts deal codes from sent record text but not received-mail lines', () => {
    expect(
      counterpartyKeysInRecordText(
        '2026-12-22T02:14:29Z 株式会社サンプル AB012345 フォームへ送信',
        ownDomains,
        inboundCounterpartyKeyRulesTestFixture,
      ),
    ).toContainEqual({ kind: 'dealCode', value: 'AB012345' });
    expect(
      counterpartyKeysInRecordText(
        '2026-12-22T02:14:29Z 受信メール: AB012345 の返信',
        ownDomains,
        inboundCounterpartyKeyRulesTestFixture,
      ),
    ).not.toContainEqual({ kind: 'dealCode', value: 'AB012345' });
  });

  it.each([
    'A012345',
    'ABCDE012345',
    'AB0123',
    'AB012345678',
    'XAB012345',
    'AB012345X',
  ])('does not treat %s as a deal code', (invalidCode) => {
    expect(
      counterpartyKeysOfInboundMessage(
        message({ subject: `Inquiry ${invalidCode}` }),
        ownDomains,
        inboundCounterpartyKeyRulesTestFixture,
      ).some((key) => key.kind === 'dealCode'),
    ).toBe(false);
  });
  it('extracts distinct record-side keys in first-appearance order', () => {
    const cases = [
      {
        text: 'info@company.example and 案件No. 12345; 交渉ルーム B000001; 090-1234-5678',
        expected: [
          { kind: 'emailDomain', value: 'company.example' },
          { kind: 'platformDealNumber', value: '12345' },
          { kind: 'platformRoomId', value: 'B000001' },
          { kind: 'callerPhoneNumber', value: '09012345678' },
        ],
      },
      {
        text: 'ドメイン: company.example; domain=company.example; bare 12345',
        expected: [{ kind: 'emailDomain', value: 'company.example' }],
      },
      {
        text: 'gmail.com github.com own-mailbox.example someone@gmail.com',
        expected: [],
      },
    ];

    for (const testCase of cases) {
      expect(
        counterpartyKeysInRecordText(
          testCase.text,
          ownDomains,
          inboundCounterpartyKeyRulesTestFixture,
        ),
      ).toEqual(testCase.expected);
    }
  });

  it('ignores company names describing an inbound message and keeps send destinations', () => {
    const cases = [
      {
        name: 'from directly',
        text: '株式会社サンプルＡからのお問い合わせの返信',
        expected: [],
      },
      {
        name: 'from after a full-width parenthesised reading',
        text: '株式会社サンプルＡ（サンプル）からのお問い合わせの返信',
        expected: [],
      },
      {
        name: 'from after a half-width parenthesised reading',
        text: '株式会社サンプルＡ (サンプル)からのお問い合わせの返信',
        expected: [],
      },
      {
        name: 'from with an alternate particle',
        text: '株式会社サンプルＡよりお問い合わせ',
        expected: [],
      },
      {
        name: 'reply directly',
        text: '株式会社サンプルＡの返事',
        expected: [],
      },
      {
        name: 'reply with an alternate noun',
        text: '株式会社サンプルＡの返信',
        expected: [],
      },
      {
        name: 'reply after a parenthesised reading',
        text: '株式会社サンプルＡ（サンプル）の返事',
        expected: [],
      },
      {
        name: 'reply with spaces around the parenthesised reading',
        text: '株式会社サンプルＡ （サンプル） の返信',
        expected: [],
      },
      {
        name: 'destination with 宛',
        text: '株式会社サンプルＡ 宛（ポータルのフォーム）',
        expected: [{ kind: 'companyName', value: 'サンプルA' }],
      },
      {
        name: 'destination with へ',
        text: '株式会社サンプルＡへ',
        expected: [{ kind: 'companyName', value: 'サンプルA' }],
      },
      {
        name: 'destination with に',
        text: '株式会社サンプルＡに送信',
        expected: [{ kind: 'companyName', value: 'サンプルA' }],
      },
      {
        name: 'company name in a table cell',
        text: '| 株式会社サンプルＡ | ポータル |',
        expected: [{ kind: 'companyName', value: 'サンプルA' }],
      },
    ];

    for (const testCase of cases)
      expect(
        counterpartyKeysInRecordText(
          testCase.text,
          ownDomains,
          inboundCounterpartyKeyRulesTestFixture,
        ),
      ).toEqual(testCase.expected);
  });

  it('ignores addresses URLs domains and phone numbers on received-mail description lines', () => {
    expect(
      counterpartyKeysInRecordText(
        '届いた受信メールの送り主 person@client.example URL https://client.example/form 電話 090-1234-5678',
        ownDomains,
        inboundCounterpartyKeyRulesTestFixture,
      ),
    ).toEqual([]);
    expect(
      counterpartyKeysInRecordText(
        '送信先 person@client.example URL https://client.example/form 電話 090-1234-5678',
        ownDomains,
        inboundCounterpartyKeyRulesTestFixture,
      ),
    ).toEqual([
      { kind: 'emailDomain', value: 'client.example' },
      { kind: 'callerPhoneNumber', value: '09012345678' },
    ]);
  });

  it.each([
    '送信者: sender@client.example',
    '送信者： sender@client.example',
    '- 送信者: sender@client.example',
    '`送信者:` sender@client.example',
  ])('treats %s as a received-mail description', (text) => {
    expect(
      counterpartyKeysInRecordText(
        text,
        ownDomains,
        inboundCounterpartyKeyRulesTestFixture,
      ),
    ).toEqual([]);
    expect(
      recipientAddressesInSendRecordText(text, {
        kind: 'emailAddress',
        value: 'sender@client.example',
      }),
    ).toEqual([]);
  });

  it('does not treat a received sender clause as a send destination', () => {
    const receivedText =
      '- 09:43:28Z、sender@housing.example の見本様からの、貸主に確認中という返事を記録しました。';
    expect(
      counterpartyKeysInRecordText(
        receivedText,
        ownDomains,
        inboundCounterpartyKeyRulesTestFixture,
      ),
    ).toEqual([]);
    expect(
      recipientAddressesInSendRecordText(receivedText, {
        kind: 'emailAddress',
        value: 'sender@housing.example',
      }),
    ).toEqual([]);

    const sentText = 'info@shop.example へ 2026-05-01T01:02:03Z に送信しました';
    expect(
      counterpartyKeysInRecordText(
        sentText,
        ownDomains,
        inboundCounterpartyKeyRulesTestFixture,
      ),
    ).toEqual([{ kind: 'emailDomain', value: 'shop.example' }]);
    expect(
      recipientAddressesInSendRecordText(sentText, {
        kind: 'emailAddress',
        value: 'info@shop.example',
      }),
    ).toEqual(['info@shop.example']);
  });

  it.each([
    {
      text: '| 写しの宛先 | copy@client.example |',
      expectedDomain: ['copy@client.example'],
    },
    {
      text: 'Cc: copy@client.example',
      expectedDomain: ['copy@client.example'],
    },
    {
      text: '写しの宛先: copy@client.example',
      expectedDomain: ['copy@client.example'],
    },
    {
      text: '| Cc | copy@client.example |',
      expectedDomain: ['copy@client.example'],
    },
    {
      text: '写し: copy@client.example',
      expectedDomain: ['copy@client.example'],
    },
    {
      text: '写しは copy@client.example と second@client.example',
      expectedDomain: ['copy@client.example', 'second@client.example'],
    },
    {
      text: 'Cc は copy@client.example',
      expectedDomain: ['copy@client.example'],
    },
  ])(
    '$text excludes carbon-copy addresses from email-address recipients',
    ({ text, expectedDomain }) => {
      expect(
        recipientAddressesInSendRecordText(text, {
          kind: 'emailAddress',
          value: 'copy@client.example',
        }),
      ).toEqual([]);
      expect(
        recipientAddressesInSendRecordText(text, {
          kind: 'emailDomain',
          value: 'client.example',
        }),
      ).toEqual(expectedDomain);
    },
  );

  it('keeps an address under a To label even when the same address is copied elsewhere', () => {
    const text = 'Cc は copy@client.example。To: copy@client.example';
    expect(
      recipientAddressesInSendRecordText(text, {
        kind: 'emailAddress',
        value: 'copy@client.example',
      }),
    ).toEqual(['copy@client.example']);
  });

  it('returns an address under a table-row To label', () => {
    expect(
      recipientAddressesInSendRecordText('| 宛先 | copy@client.example |', {
        kind: 'emailAddress',
        value: 'copy@client.example',
      }),
    ).toEqual(['copy@client.example']);
  });
});

describe('inbound task text counterparty gate', () => {
  const taskText = (
    overrides: Partial<InboundTaskText> = {},
  ): InboundTaskText => ({
    issueUrl: 'https://github.com/example/tasks/issues/200',
    title: 'Unrelated task',
    body: 'No matching value',
    inboundWrittenComments: [],
    otherComments: [],
    ...overrides,
  });

  it('matches a sender address in title, body, or inbound-written comments', () => {
    const placements: Partial<InboundTaskText>[] = [
      { title: 'Follow-up from hanako@client-a.example' },
      { body: 'Sender: hanako@client-a.example' },
      { inboundWrittenComments: ['Sender: hanako@client-a.example'] },
    ];
    for (const placement of placements)
      expect(
        isInboundTaskTextMentioningCounterparty(
          message({ senderAddress: 'hanako@client-a.example' }),
          taskText(placement),
          ownDomains,
          inboundCounterpartyKeyRulesTestFixture,
        ),
      ).toBe(true);
  });

  it('matches an inbound-written sender header but not quoted addresses or domains', () => {
    const messageInput = message({ senderAddress: 'hanako@client-a.example' });
    expect(
      isInboundTaskTextMentioningCounterparty(
        messageInput,
        taskText({
          inboundWrittenComments: ['Sender: hanako@client-a.example'],
        }),
        ownDomains,
        inboundCounterpartyKeyRulesTestFixture,
      ),
    ).toBe(true);
    expect(
      isInboundTaskTextMentioningCounterparty(
        messageInput,
        taskText({
          inboundWrittenComments: [
            '本文に hanako@client-a.example と https://client-a.example/form を引用',
          ],
        }),
        ownDomains,
        inboundCounterpartyKeyRulesTestFixture,
      ),
    ).toBe(false);
  });

  it('matches the remaining gate key forms and applies comment containment rules', () => {
    const cases: {
      name: string;
      message: Partial<InboundMessage>;
      taskText: Partial<InboundTaskText>;
      expected: boolean;
    }[] = [
      {
        name: 'digit-only phone match',
        message: {
          subject: '留守電 03-1234-5678',
          senderAddress: 'noreply@service.example',
        },
        taskText: { body: '折り返し先 0312345678' },
        expected: true,
      },
      {
        name: 'company name in title',
        message: {
          subject: '株式会社サンプルからの問い合わせ',
          senderAddress: 'noreply@service.example',
        },
        taskText: { title: '株式会社サンプルの対応' },
        expected: true,
      },
      {
        name: 'company and domain keys in one title',
        message: {
          subject: '株式会社B client-b.example の見積もり',
          senderAddress: 'hanako@client-b.example',
        },
        taskText: { title: '株式会社B client-b.example の案件' },
        expected: true,
      },
      {
        name: 'platform deal number in body',
        message: {
          subject: '案件No 80012の通知',
          senderAddress: 'noreply@service.example',
        },
        taskText: { body: '案件No 80012を確認' },
        expected: true,
      },
      {
        name: 'subdomain matches but lookalike domain does not',
        message: { senderAddress: 'hanako@mail.client-a.example' },
        taskText: { body: 'mail.client-a.example' },
        expected: true,
      },
      {
        name: 'lookalike domain is not a match',
        message: { senderAddress: 'hanako@client-a.example' },
        taskText: { body: 'myclient-a.example' },
        expected: false,
      },
      {
        name: 'ordinary comment can match a sender address',
        message: { senderAddress: 'hanako@client-a.example' },
        taskText: { otherComments: ['Sent to hanako@client-a.example'] },
        expected: true,
      },
      {
        name: 'received comment cannot match a sender address',
        message: { senderAddress: 'hanako@client-a.example' },
        taskText: {
          otherComments: [
            '2026-12-01T10:00:00Z From: hanako@client-a.example を受信した評価',
          ],
        },
        expected: false,
      },
      {
        name: 'bulk sender without another key has no gate key',
        message: {
          senderAddress: 'noreply@service.example',
          hasSenderUnsubscribeHeader: true,
        },
        taskText: { body: 'Any task text' },
        expected: false,
      },
    ];
    for (const testCase of cases)
      expect(
        isInboundTaskTextMentioningCounterparty(
          message(testCase.message),
          taskText(testCase.taskText),
          ownDomains,
          inboundCounterpartyKeyRulesTestFixture,
        ),
      ).toBe(testCase.expected);
  });
});

describe('counterparty record owner resolution', () => {
  it('routes a reply when the send-record comment was created at 13:00Z before the 13:10Z receipt', () => {
    expect(
      counterpartyRecordOwnerIssueUrls(
        message({
          senderAddress: 'person1@client.example',
          sentAtIso: '2026-12-24T13:10:00Z',
        }),
        [
          {
            ...task('16', '2026-12-24T13:00:00Z', {
              kind: 'emailDomain',
              value: 'client.example',
            }),
            recordedCounterpartyKeys: [
              {
                key: { kind: 'emailDomain', value: 'client.example' },
                recordedAtIso: '2026-12-24T13:00:00Z',
                recipientAddress: 'person1@client.example',
              },
            ],
          },
        ],
        ownDomains,
        inboundCounterpartyKeyRulesTestFixture,
      ),
    ).toEqual(['https://github.com/example/tasks/issues/16']);
  });

  it('does not route a reply by its company domain alone when the record has no recipient address', () => {
    expect(
      counterpartyRecordOwnerIssueUrls(
        message({
          senderAddress: 'person2@client.example',
          sentAtIso: '2026-12-24T13:10:00Z',
        }),
        [
          task('17', '2026-12-24T13:00:00Z', {
            kind: 'emailDomain',
            value: 'client.example',
          }),
        ],
        ownDomains,
        inboundCounterpartyKeyRulesTestFixture,
      ),
    ).toEqual([]);
  });

  it('matches a platform deal number despite an unrelated recorded recipient address', () => {
    expect(
      counterpartyRecordOwnerIssueUrls(
        message({
          subject: '売り案件No. 90001の交渉に新着メッセージがあります',
        }),
        [
          {
            issueUrl: 'https://github.com/example/tasks/issues/94',
            recordedCounterpartyKeys: [
              {
                key: { kind: 'platformDealNumber', value: '90001' },
                recordedAtIso: '2026-12-24T07:00:00Z',
                recipientAddress: 'unrelated@other.example',
              },
            ],
          },
        ],
        ownDomains,
        inboundCounterpartyKeyRulesTestFixture,
      ),
    ).toEqual(['https://github.com/example/tasks/issues/94']);
  });

  it('accepts only matching records at or before the receipt and excludes ineligible keys', () => {
    const cases = [
      {
        name: 'domain before receipt',
        input: message(),
        tasks: [
          {
            ...task('1', '2026-12-24T07:59:59Z', {
              kind: 'emailDomain' as const,
              value: 'company.example',
            }),
            recordedCounterpartyKeys: [
              {
                key: { kind: 'emailDomain' as const, value: 'company.example' },
                recordedAtIso: '2026-12-24T07:59:59Z',
                recipientAddress: 'sender@company.example',
              },
            ],
          },
        ],
        expected: ['https://github.com/example/tasks/issues/1'],
      },
      {
        name: 'domain after receipt',
        input: message(),
        tasks: [
          task('2', '2026-12-24T08:00:01Z', {
            kind: 'emailDomain',
            value: 'company.example',
          }),
        ],
        expected: [],
      },
      {
        name: 'domain exactly at receipt',
        input: message(),
        tasks: [
          {
            ...task('3', receiptTime, {
              kind: 'emailDomain' as const,
              value: 'company.example',
            }),
            recordedCounterpartyKeys: [
              {
                key: { kind: 'emailDomain' as const, value: 'company.example' },
                recordedAtIso: receiptTime,
                recipientAddress: 'sender@company.example',
              },
            ],
          },
        ],
        expected: ['https://github.com/example/tasks/issues/3'],
      },
      {
        name: 'public webmail',
        input: message({ senderAddress: 'person@gmail.com' }),
        tasks: [
          task('4', '2026-12-24T07:59:59Z', {
            kind: 'emailDomain',
            value: 'gmail.com',
          }),
        ],
        expected: [],
      },
      {
        name: 'own mailbox domain',
        input: message({ senderAddress: 'person@own-mailbox.example' }),
        tasks: [
          task('5', '2026-12-24T07:59:59Z', {
            kind: 'emailDomain',
            value: 'own-mailbox.example',
          }),
        ],
        expected: [],
      },
      {
        name: 'service domain',
        input: message({ senderAddress: 'noreply@github.com' }),
        tasks: [
          task('6', '2026-12-24T07:59:59Z', {
            kind: 'emailDomain',
            value: 'github.com',
          }),
        ],
        expected: [],
      },
      {
        name: 'labelled domain',
        input: message(),
        tasks: [
          {
            ...task('7', '2026-12-24T07:59:59Z', {
              kind: 'emailDomain' as const,
              value: 'company.example',
            }),
            recordedCounterpartyKeys: [
              {
                key: { kind: 'emailDomain' as const, value: 'company.example' },
                recordedAtIso: '2026-12-24T07:59:59Z',
                recipientAddress: 'sender@company.example',
              },
            ],
          },
        ],
        expected: ['https://github.com/example/tasks/issues/7'],
      },
      {
        name: 'SERVICE-A labelled deal before receipt',
        input: message({
          subject: '売り案件No. 12345の交渉に新着メッセージがあります',
        }),
        tasks: [
          task('8', '2026-12-24T07:59:59Z', {
            kind: 'platformDealNumber',
            value: '12345',
          }),
        ],
        expected: ['https://github.com/example/tasks/issues/8'],
      },
      {
        name: 'SERVICE-A bare number, a later record by another task does not suppress the earlier waiting task',
        input: message({
          subject: '売り案件No. 12345の交渉に新着メッセージがあります',
        }),
        tasks: [
          task('9', '2026-12-24T07:59:59Z', {
            kind: 'platformDealNumber',
            value: '12345',
          }),
          task('10', '2026-12-24T08:00:01Z', {
            kind: 'platformDealNumber',
            value: '12345',
          }),
        ],
        expected: ['https://github.com/example/tasks/issues/9'],
      },
      {
        name: 'SERVICE-B room',
        input: message({
          subject: '【SERVICE-B】2件の交渉ルームに新着メッセージがあります',
          body: '交渉ルーム B000001',
        }),
        tasks: [
          task('11', '2026-12-24T07:59:59Z', {
            kind: 'platformRoomId',
            value: 'B000001',
          }),
        ],
        expected: ['https://github.com/example/tasks/issues/11'],
      },
      {
        name: 'voicemail before receipt',
        input: message({ subject: '留守電のお知らせ (09012345678)' }),
        tasks: [
          task('12', '2026-12-24T07:59:59Z', {
            kind: 'callerPhoneNumber',
            value: '09012345678',
          }),
        ],
        expected: ['https://github.com/example/tasks/issues/12'],
      },
      {
        name: 'voicemail late audit quote',
        input: message({ subject: '留守電のお知らせ (09012345678)' }),
        tasks: [
          task('13', '2026-12-24T08:00:01Z', {
            kind: 'callerPhoneNumber',
            value: '09012345678',
          }),
        ],
        expected: [],
      },
      {
        name: 'distinct sorted owners',
        input: message(),
        tasks: [
          {
            ...task('15', '2026-12-24T07:59:59Z', {
              kind: 'emailDomain' as const,
              value: 'company.example',
            }),
            recordedCounterpartyKeys: [
              {
                key: { kind: 'emailDomain' as const, value: 'company.example' },
                recordedAtIso: '2026-12-24T07:59:59Z',
                recipientAddress: 'sender@company.example',
              },
            ],
          },
          {
            ...task('14', '2026-12-24T07:59:59Z', {
              kind: 'emailDomain' as const,
              value: 'company.example',
            }),
            recordedCounterpartyKeys: [
              {
                key: { kind: 'emailDomain' as const, value: 'company.example' },
                recordedAtIso: '2026-12-24T07:59:59Z',
                recipientAddress: 'sender@company.example',
              },
            ],
          },
        ],
        expected: [
          'https://github.com/example/tasks/issues/14',
          'https://github.com/example/tasks/issues/15',
        ],
      },
    ];

    for (const testCase of cases) {
      expect(
        counterpartyRecordOwnerIssueUrls(
          testCase.input,
          testCase.tasks,
          ownDomains,
          inboundCounterpartyKeyRulesTestFixture,
        ),
      ).toEqual(testCase.expected);
    }
  });
});

describe('counterparty record owner when several tasks record the same identifier', () => {
  it('routes to the one task whose record of the identifier is the latest before the receipt', () => {
    const cases = [
      {
        name: 'latest record among several tasks before receipt',
        input: message({
          subject: '売り案件No. 90001の交渉に新着メッセージがあります',
        }),
        tasks: [
          task('21', '2026-12-24T06:00:00Z', {
            kind: 'platformDealNumber',
            value: '90001',
          }),
          task('22', '2026-12-24T07:30:00Z', {
            kind: 'platformDealNumber',
            value: '90001',
          }),
          task('23', '2026-12-24T05:00:00Z', {
            kind: 'platformDealNumber',
            value: '90001',
          }),
        ],
        expected: ['https://github.com/example/tasks/issues/22'],
      },
      {
        name: 'latest record tied between two tasks stays ambiguous',
        input: message({
          subject: '売り案件No. 90001の交渉に新着メッセージがあります',
        }),
        tasks: [
          task('24', '2026-12-24T07:30:00Z', {
            kind: 'platformDealNumber',
            value: '90001',
          }),
          task('25', '2026-12-24T07:30:00Z', {
            kind: 'platformDealNumber',
            value: '90001',
          }),
        ],
        expected: [
          'https://github.com/example/tasks/issues/24',
          'https://github.com/example/tasks/issues/25',
        ],
      },
      {
        name: 'a task mentioned again later beats one whose first mention is later',
        input: message({
          sentAtIso: '2026-12-25T06:00:00Z',
          subject: '【SERVICE-B】1件の交渉ルームに新着メッセージがあります',
          body: '交渉ルーム B000003',
        }),
        tasks: [
          {
            issueUrl: 'https://github.com/example/tasks/issues/41',
            recordedCounterpartyKeys: [
              {
                key: { kind: 'platformRoomId' as const, value: 'B000003' },
                recordedAtIso: '2026-12-22T10:00:00Z',
              },
              {
                key: { kind: 'platformRoomId' as const, value: 'B000003' },
                recordedAtIso: '2026-12-25T04:25:00Z',
              },
            ],
          },
          {
            issueUrl: 'https://github.com/example/tasks/issues/42',
            recordedCounterpartyKeys: [
              {
                key: { kind: 'platformRoomId' as const, value: 'B000003' },
                recordedAtIso: '2026-12-24T05:05:00Z',
              },
              {
                key: { kind: 'platformRoomId' as const, value: 'B000003' },
                recordedAtIso: '2026-12-25T00:34:00Z',
              },
            ],
          },
        ],
        expected: ['https://github.com/example/tasks/issues/41'],
      },
      {
        name: 'SERVICE-B room with several records picks the latest',
        input: message({
          subject: '【SERVICE-B】2件の交渉ルームに新着メッセージがあります',
          body: '交渉ルーム B000002',
        }),
        tasks: [
          task('26', '2026-12-24T01:00:00Z', {
            kind: 'platformRoomId',
            value: 'B000002',
          }),
          task('27', '2026-12-24T07:00:00Z', {
            kind: 'platformRoomId',
            value: 'B000002',
          }),
        ],
        expected: ['https://github.com/example/tasks/issues/27'],
      },
    ];

    for (const testCase of cases) {
      expect({
        name: testCase.name,
        owners: counterpartyRecordOwnerIssueUrls(
          testCase.input,
          testCase.tasks,
          ownDomains,
          inboundCounterpartyKeyRulesTestFixture,
        ),
      }).toEqual({ name: testCase.name, owners: testCase.expected });
    }
  });
});

describe('waiting task among several tasks recording the same identifier', () => {
  const dealMessage = message({
    subject: '売り案件No. 90001の交渉に新着メッセージがあります',
  });
  const dealKey = { kind: 'platformDealNumber' as const, value: '90001' };
  const recordOf = (
    issueNumber: string,
    recordedAtIso: string,
    repliedAtIsos: string[],
    replyKey: CounterpartyKey = dealKey,
  ) => ({
    issueUrl: `https://github.com/example/tasks/issues/${issueNumber}`,
    recordedCounterpartyKeys: [{ key: dealKey, recordedAtIso }],
    replies: repliedAtIsos.map((repliedAtIso) => ({
      key: replyKey,
      repliedAtIso,
    })),
  });

  it('routes to the one task still waiting for a reply rather than to the later record', () => {
    const cases = [
      {
        name: 'the later record already got a reply, the earlier one still waits',
        tasks: [
          recordOf('51', '2026-12-24T06:00:00Z', ['2026-12-24T06:30:00Z']),
          recordOf('52', '2026-12-24T05:00:00Z', []),
        ],
        expected: ['https://github.com/example/tasks/issues/52'],
      },
      {
        name: 'a reply arriving after the receipt does not end the wait',
        tasks: [
          recordOf('53', '2026-12-24T06:00:00Z', ['2026-12-24T08:30:00Z']),
          recordOf('54', '2026-12-24T05:00:00Z', []),
        ],
        expected: ['https://github.com/example/tasks/issues/53'],
      },
      {
        name: 'a reply from another counterparty does not end the wait',
        tasks: [
          recordOf('60', '2026-12-24T05:00:00Z', ['2026-12-24T06:30:00Z'], {
            kind: 'emailDomain',
            value: 'other.example',
          }),
          recordOf('61', '2026-12-24T06:00:00Z', ['2026-12-24T06:30:00Z']),
        ],
        expected: ['https://github.com/example/tasks/issues/60'],
      },
      {
        name: 'several tasks still waiting: the latest sent record wins',
        tasks: [
          recordOf('55', '2026-12-24T05:00:00Z', []),
          recordOf('56', '2026-12-24T06:00:00Z', []),
        ],
        expected: ['https://github.com/example/tasks/issues/56'],
      },
      {
        name: 'a single record already replied to still routes to that task',
        tasks: [
          recordOf('57', '2026-12-24T06:00:00Z', ['2026-12-24T06:30:00Z']),
        ],
        expected: ['https://github.com/example/tasks/issues/57'],
      },
      {
        name: 'no record is waiting when every recording task already got a reply',
        tasks: [
          recordOf('58', '2026-12-24T06:00:00Z', ['2026-12-24T06:30:00Z']),
          recordOf('59', '2026-12-24T05:00:00Z', ['2026-12-24T05:30:00Z']),
        ],
        expected: [],
      },
    ];

    for (const testCase of cases) {
      expect({
        name: testCase.name,
        owners: counterpartyRecordOwnerIssueUrls(
          dealMessage,
          testCase.tasks,
          ownDomains,
          inboundCounterpartyKeyRulesTestFixture,
        ),
      }).toEqual({ name: testCase.name, owners: testCase.expected });
    }
  });
});

describe('waiting task when another task records the key after the receipt', () => {
  it('keeps the waiting task as owner when a later task records the same key after the receipt', () => {
    const laterReceipt = message({
      sentAtIso: '2026-12-24T10:00:00Z',
      subject: '売り案件No. 90001の交渉に新着メッセージがあります',
    });
    expect(
      counterpartyRecordOwnerIssueUrls(
        laterReceipt,
        [
          task('71', '2026-12-24T09:00:00Z', {
            kind: 'platformDealNumber',
            value: '90001',
          }),
          task('72', '2026-12-24T10:30:00Z', {
            kind: 'platformDealNumber',
            value: '90001',
          }),
        ],
        ownDomains,
        inboundCounterpartyKeyRulesTestFixture,
      ),
    ).toEqual(['https://github.com/example/tasks/issues/71']);
  });
});

describe('strict receipt boundary for waiting replies', () => {
  it.each([
    {
      name: 'a reply at the receipt is still waiting and the latest send wins',
      repliedAtIso: '2026-12-24T08:00:00Z',
      expected: ['https://github.com/example/tasks/issues/91'],
    },
    {
      name: 'a reply before the receipt ends the wait',
      repliedAtIso: '2026-12-24T07:59:59Z',
      expected: ['https://github.com/example/tasks/issues/92'],
    },
  ])('$name', ({ repliedAtIso, expected }) => {
    const input = message({
      sentAtIso: receiptTime,
      subject: '売り案件No. 90001の交渉に新着メッセージがあります',
    });
    const tasks = [
      {
        issueUrl: 'https://github.com/example/tasks/issues/91',
        recordedCounterpartyKeys: [
          {
            key: { kind: 'platformDealNumber' as const, value: '90001' },
            recordedAtIso: '2026-12-24T07:30:00Z',
          },
        ],
        replies: [
          {
            key: { kind: 'platformDealNumber' as const, value: '90001' },
            repliedAtIso,
          },
        ],
      },
      {
        issueUrl: 'https://github.com/example/tasks/issues/92',
        recordedCounterpartyKeys: [
          {
            key: { kind: 'platformDealNumber' as const, value: '90001' },
            recordedAtIso: '2026-12-24T07:00:00Z',
          },
        ],
        replies: [],
      },
    ];

    expect(
      counterpartyRecordOwnerIssueUrls(
        input,
        tasks,
        ownDomains,
        inboundCounterpartyKeyRulesTestFixture,
      ),
    ).toEqual(expected);
  });
});

describe('counterparty record triage candidates', () => {
  it.each([
    {
      name: 'returns a same-domain task when the recorded recipient differs',
      input: message({ senderAddress: 'second@acme.example' }),
      tasks: [
        {
          ...task('81', '2026-12-24T07:00:00Z', {
            kind: 'emailDomain',
            value: 'acme.example',
          }),
          recordedCounterpartyKeys: [
            {
              key: { kind: 'emailDomain' as const, value: 'acme.example' },
              recordedAtIso: '2026-12-24T07:00:00Z',
              recipientAddress: 'first@acme.example',
            },
          ],
        },
      ],
      expected: [
        {
          issueUrl: 'https://github.com/example/tasks/issues/81',
          sendRecordRank: 'latestBeforeReceipt',
        },
      ],
    },
    {
      name: 'does not return a free-mail sender domain',
      input: message({ senderAddress: 'second@gmail.com' }),
      tasks: [
        task('82', '2026-12-24T07:00:00Z', {
          kind: 'emailDomain',
          value: 'gmail.com',
        }),
      ],
      expected: [],
    },
    {
      name: 'does not return a service sender domain',
      input: message({ senderAddress: 'bot@github.com' }),
      tasks: [
        task('83', '2026-12-24T07:00:00Z', {
          kind: 'emailDomain',
          value: 'github.com',
        }),
      ],
      expected: [],
    },
    {
      name: 'does not return a record created after the receipt',
      input: message({ senderAddress: 'second@acme.example' }),
      tasks: [
        {
          ...task('84', '2026-12-24T07:00:00Z', {
            kind: 'emailDomain',
            value: 'acme.example',
          }),
          recordedCounterpartyKeys: [
            {
              key: { kind: 'emailDomain' as const, value: 'acme.example' },
              recordedAtIso: '2026-12-24T07:00:00Z',
              commentCreatedAtIso: '2026-12-24T08:00:01Z',
            },
          ],
        },
      ],
      expected: [],
    },
  ])('$name', ({ input, tasks, expected }) => {
    expect(
      counterpartyRecordCandidatesOf(
        input,
        tasks,
        ownDomains,
        inboundCounterpartyKeyRulesTestFixture,
      ),
    ).toEqual(expected);
  });

  it('returns every replied platform task and ranks the latest send, including ties', () => {
    const input = message({
      subject: '売り案件No. 90001の交渉に新着メッセージがあります',
    });
    const tasks = [
      {
        ...task('85', '2026-12-24T06:00:00Z', {
          kind: 'platformDealNumber',
          value: '90001',
        }),
        replies: [
          {
            key: { kind: 'platformDealNumber' as const, value: '90001' },
            repliedAtIso: '2026-12-24T06:30:00Z',
          },
        ],
      },
      {
        ...task('86', '2026-12-24T07:30:00Z', {
          kind: 'platformDealNumber',
          value: '90001',
        }),
        replies: [
          {
            key: { kind: 'platformDealNumber' as const, value: '90001' },
            repliedAtIso: '2026-12-24T07:45:00Z',
          },
        ],
      },
      {
        ...task('87', '2026-12-24T07:30:00Z', {
          kind: 'platformDealNumber',
          value: '90001',
        }),
        replies: [
          {
            key: { kind: 'platformDealNumber' as const, value: '90001' },
            repliedAtIso: '2026-12-24T07:50:00Z',
          },
        ],
      },
    ];

    expect(
      counterpartyRecordCandidatesOf(
        input,
        tasks,
        ownDomains,
        inboundCounterpartyKeyRulesTestFixture,
      ),
    ).toEqual([
      {
        issueUrl: 'https://github.com/example/tasks/issues/85',
        sendRecordRank: 'earlierBeforeReceipt',
      },
      {
        issueUrl: 'https://github.com/example/tasks/issues/86',
        sendRecordRank: 'latestBeforeReceipt',
      },
      {
        issueUrl: 'https://github.com/example/tasks/issues/87',
        sendRecordRank: 'latestBeforeReceipt',
      },
    ]);
  });

  it('returns no candidate for an exact recipient route', () => {
    const input = message({ senderAddress: 'first@acme.example' });
    const key = { kind: 'emailDomain' as const, value: 'acme.example' };
    const tasks = [
      {
        ...task('88', '2026-12-24T07:00:00Z', key),
        labels: ['story'],
        recordedCounterpartyKeys: [
          {
            key,
            recordedAtIso: '2026-12-24T07:00:00Z',
            recipientAddress: input.senderAddress,
          },
        ],
      },
    ];

    expect(
      counterpartyRecordCandidatesOf(
        input,
        tasks,
        ownDomains,
        inboundCounterpartyKeyRulesTestFixture,
      ),
    ).toEqual([]);
  });

  it('excludes a Story candidate when a regular task holds the same domain record', () => {
    const key = { kind: 'emailDomain' as const, value: 'acme.example' };
    const input = message({ senderAddress: 'second@acme.example' });
    const record = (recipientAddress: string) => ({
      key,
      recordedAtIso: '2026-12-24T07:00:00Z',
      recipientAddress,
    });
    expect(
      counterpartyRecordCandidatesOf(
        input,
        [
          {
            ...task('89', '2026-12-24T07:00:00Z', key),
            labels: ['story'],
            recordedCounterpartyKeys: [record('first@acme.example')],
          },
          {
            ...task('90', '2026-12-24T07:00:00Z', key),
            recordedCounterpartyKeys: [record('first@acme.example')],
          },
        ],
        ownDomains,
        inboundCounterpartyKeyRulesTestFixture,
      ),
    ).toEqual([
      {
        issueUrl: 'https://github.com/example/tasks/issues/90',
        sendRecordRank: 'latestBeforeReceipt',
      },
    ]);
  });

  it('excludes a Story candidate when regular tasks hold the same platform key', () => {
    const key = {
      kind: 'platformRoomId' as const,
      value: 'Z900002',
    };
    const input = message({
      subject: '【SERVICE-B】1件の交渉ルームに新着メッセージがあります',
      body: '交渉ルーム Z900002',
    });
    const record = (recordedAtIso: string) => ({
      key,
      recordedAtIso,
    });
    const repliedAtIso = '2026-12-24T07:30:00Z';
    expect(
      counterpartyRecordCandidatesOf(
        input,
        [
          {
            ...task('91', '2026-12-24T07:00:00Z', key),
            labels: ['story'],
            recordedCounterpartyKeys: [record('2026-12-24T07:00:00Z')],
            replies: [{ key, repliedAtIso }],
          },
          {
            ...task('92', '2026-12-24T07:10:00Z', key),
            recordedCounterpartyKeys: [record('2026-12-24T07:10:00Z')],
            replies: [{ key, repliedAtIso }],
          },
        ],
        ownDomains,
        inboundCounterpartyKeyRulesTestFixture,
      ),
    ).toEqual([
      {
        issueUrl: 'https://github.com/example/tasks/issues/92',
        sendRecordRank: 'latestBeforeReceipt',
      },
    ]);
  });
});

describe('company name of a callback voicemail', () => {
  const voicemail = (body: string) =>
    message({
      subject: '(0312345678)さんから留守電メッセージ(17:27)',
      body,
      senderAddress: 'notification@service-c.example',
    });

  it('takes the company name from the transcript and matches a task that recorded the name before the call', () => {
    const cases = [
      {
        name: 'transcript names the company',
        body: 'お世話になります株式会社サンプル工業の山田と申します。折り返しをお願いします。',
        tasks: [
          task('31', '2026-12-24T07:00:00Z', {
            kind: 'companyName',
            value: 'サンプル工業',
          }),
        ],
        expected: ['https://github.com/example/tasks/issues/31'],
      },
      {
        name: 'transcript names the company without the 株式会社 prefix',
        body: '私例示システム社の上原と申します。折り返しをお願いします。',
        tasks: [
          task('34', '2026-12-24T07:00:00Z', {
            kind: 'companyName',
            value: '例示システム社',
          }),
        ],
        expected: ['https://github.com/example/tasks/issues/34'],
      },
      {
        name: 'company name recorded after the call does not match',
        body: 'お世話になります株式会社サンプル工業の山田と申します。折り返しをお願いします。',
        tasks: [
          task('32', '2026-12-24T08:00:01Z', {
            kind: 'companyName',
            value: 'サンプル工業',
          }),
        ],
        expected: [],
      },
      {
        name: 'no company name in the transcript',
        body: '折り返しの電話をお願いします。',
        tasks: [
          task('33', '2026-12-24T07:00:00Z', {
            kind: 'companyName',
            value: 'サンプル工業',
          }),
        ],
        expected: [],
      },
    ];
    for (const testCase of cases)
      expect({
        name: testCase.name,
        owners: counterpartyRecordOwnerIssueUrls(
          voicemail(testCase.body),
          testCase.tasks,
          ownDomains,
          inboundCounterpartyKeyRulesTestFixture,
        ),
      }).toEqual({ name: testCase.name, owners: testCase.expected });
  });

  it('matches a callback voicemail when the recorded recipient address is not the notification sender', () => {
    expect(
      counterpartyRecordOwnerIssueUrls(
        voicemail(
          'お世話になります株式会社サンプル工業の山田と申します。折り返しをお願いします。',
        ),
        [
          {
            issueUrl: 'https://github.com/example/tasks/issues/35',
            recordedCounterpartyKeys: [
              {
                key: { kind: 'companyName', value: 'サンプル工業' },
                recordedAtIso: '2026-12-24T07:00:00Z',
                recipientAddress: 'person1@client.example',
              },
            ],
          },
        ],
        ownDomains,
        inboundCounterpartyKeyRulesTestFixture,
      ),
    ).toEqual(['https://github.com/example/tasks/issues/35']);
  });

  it('extracts the company name from record text with or without a space after 株式会社', () => {
    expect(
      counterpartyKeysInRecordText(
        '相手: 株式会社サンプル工業（窓口）\n連絡: 株式会社 サンプル工業様',
        ownDomains,
        inboundCounterpartyKeyRulesTestFixture,
      ).filter((key) => key.kind === 'companyName'),
    ).toEqual([{ kind: 'companyName', value: 'サンプル工業' }]);
  });

  it('makes the deal-code send task the owner and ignores a same-domain task', () => {
    const input = message({
      senderAddress: 'person@sample.example',
      subject: 'Inquiry (AB012345 / printing)',
    });
    expect(
      counterpartyRecordOwnerIssueUrls(
        input,
        [
          {
            ...task('201', '2026-12-24T07:00:00Z', {
              kind: 'dealCode',
              value: 'AB012345',
            }),
            recordedCounterpartyKeys: [
              {
                key: { kind: 'dealCode', value: 'AB012345' },
                recordedAtIso: '2026-12-24T07:00:00Z',
              },
            ],
          },
          {
            ...task('202', '2026-12-24T07:30:00Z', {
              kind: 'emailDomain',
              value: 'sample.example',
            }),
            recordedCounterpartyKeys: [
              {
                key: { kind: 'emailDomain', value: 'sample.example' },
                recordedAtIso: '2026-12-24T07:30:00Z',
                recipientAddress: 'person@sample.example',
              },
            ],
          },
        ],
        ownDomains,
        inboundCounterpartyKeyRulesTestFixture,
      ),
    ).toEqual(['https://github.com/example/tasks/issues/201']);
  });

  it('ranks every replied deal-code task and marks only the latest send', () => {
    const input = message({
      senderAddress: 'person@sample.example',
      subject: 'Inquiry (AB012345 / printing)',
    });
    const key = { kind: 'dealCode' as const, value: 'AB012345' };
    expect(
      counterpartyRecordCandidatesOf(
        input,
        [
          {
            ...task('203', '2026-12-24T06:00:00Z', key),
            recordedCounterpartyKeys: [
              { key, recordedAtIso: '2026-12-24T06:00:00Z' },
            ],
            replies: [{ key, repliedAtIso: '2026-12-24T06:30:00Z' }],
          },
          {
            ...task('204', '2026-12-24T07:00:00Z', key),
            recordedCounterpartyKeys: [
              { key, recordedAtIso: '2026-12-24T07:00:00Z' },
            ],
            replies: [{ key, repliedAtIso: '2026-12-24T07:30:00Z' }],
          },
        ],
        ownDomains,
        inboundCounterpartyKeyRulesTestFixture,
      ),
    ).toEqual([
      {
        issueUrl: 'https://github.com/example/tasks/issues/203',
        sendRecordRank: 'earlierBeforeReceipt',
      },
      {
        issueUrl: 'https://github.com/example/tasks/issues/204',
        sendRecordRank: 'latestBeforeReceipt',
      },
    ]);
  });

  it('uses an exact sender address when no task recorded the subject code', () => {
    const input = message({
      senderAddress: 'person@sample.example',
      subject: 'Invoice INV20261201',
    });
    expect(
      counterpartyRecordOwnerIssueUrls(
        input,
        [
          {
            ...task('206', '2026-12-24T07:00:00Z', {
              kind: 'emailAddress',
              value: 'person@sample.example',
            }),
            recordedCounterpartyKeys: [
              {
                key: {
                  kind: 'emailAddress',
                  value: 'person@sample.example',
                },
                recordedAtIso: '2026-12-24T07:00:00Z',
                recipientAddress: 'person@sample.example',
              },
            ],
          },
        ],
        ownDomains,
        inboundCounterpartyKeyRulesTestFixture,
      ),
    ).toEqual(['https://github.com/example/tasks/issues/206']);
  });

  it('ranks a domain record with another address when no task recorded the subject code', () => {
    const input = message({
      senderAddress: 'person@sample.example',
      subject: 'Invoice INV20261201',
    });
    expect(
      counterpartyRecordCandidatesOf(
        input,
        [
          {
            ...task('207', '2026-12-24T07:00:00Z', {
              kind: 'emailDomain',
              value: 'sample.example',
            }),
            recordedCounterpartyKeys: [
              {
                key: { kind: 'emailDomain', value: 'sample.example' },
                recordedAtIso: '2026-12-24T07:00:00Z',
                recipientAddress: 'other@sample.example',
              },
            ],
          },
        ],
        ownDomains,
        inboundCounterpartyKeyRulesTestFixture,
      ),
    ).toEqual([
      {
        issueUrl: 'https://github.com/example/tasks/issues/207',
        sendRecordRank: 'latestBeforeReceipt',
      },
    ]);
  });

  it('ignores a subject code recorded after receipt', () => {
    const input = message({
      senderAddress: 'person@sample.example',
      subject: 'Invoice INV20261201',
    });
    expect(
      counterpartyRecordOwnerIssueUrls(
        input,
        [
          {
            ...task('208', '2026-12-24T07:00:00Z', {
              kind: 'emailAddress',
              value: 'person@sample.example',
            }),
            recordedCounterpartyKeys: [
              {
                key: {
                  kind: 'emailAddress',
                  value: 'person@sample.example',
                },
                recordedAtIso: '2026-12-24T07:00:00Z',
                recipientAddress: 'person@sample.example',
              },
            ],
          },
          {
            ...task('209', '2026-12-24T08:00:01Z', {
              kind: 'dealCode',
              value: 'INV20261201',
            }),
            recordedCounterpartyKeys: [
              {
                key: { kind: 'dealCode', value: 'INV20261201' },
                recordedAtIso: '2026-12-24T08:00:01Z',
              },
            ],
          },
        ],
        ownDomains,
        inboundCounterpartyKeyRulesTestFixture,
      ),
    ).toEqual(['https://github.com/example/tasks/issues/208']);
  });

  it('keeps an exact-domain record without an address as a ranked candidate', () => {
    expect(
      counterpartyRecordCandidatesOf(
        message({ senderAddress: 'person@sample.example' }),
        [
          {
            ...task('205', '2026-12-24T07:00:00Z', {
              kind: 'emailDomain',
              value: 'sample.example',
            }),
            recordedCounterpartyKeys: [
              {
                key: { kind: 'emailDomain', value: 'sample.example' },
                recordedAtIso: '2026-12-24T07:00:00Z',
              },
            ],
          },
        ],
        ownDomains,
        inboundCounterpartyKeyRulesTestFixture,
      ),
    ).toEqual([
      {
        issueUrl: 'https://github.com/example/tasks/issues/205',
        sendRecordRank: 'latestBeforeReceipt',
      },
    ]);
  });
});

describe('organization label of a domain', () => {
  it.each([
    { domain: 'sample-lights.example', expected: 'sample-lights' },
    { domain: 'sample-lights.example', expected: 'sample-lights' },
    { domain: 'mail.sample-lights.com', expected: 'sample-lights' },
    { domain: 'SAMPLE-LIGHTS.EXAMPLE', expected: 'sample-lights' },
    { domain: 'mail.example', expected: null },
    { domain: 'abcd.example', expected: null },
    { domain: 'localhost', expected: null },
  ])('gives $expected for $domain', ({ domain, expected }) => {
    expect(organizationLabelOfDomain(domain)).toBe(expected);
  });
});
