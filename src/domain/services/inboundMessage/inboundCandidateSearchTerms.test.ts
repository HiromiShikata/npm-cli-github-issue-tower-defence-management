import type { InboundMessage } from '../../entities/inboundMessage/InboundMessage';
import {
  candidateSearchTermsOf,
  labeledPlatformIdentifiersOf,
  platformIdentifierTermsOf,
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
        senderAddress: 'sender@example.com',
        counterpartyTerm: null,
        extraTerm: '09012345678',
      },
    },
    {
      name: 'gmail normalises a +81 subject number to a leading zero',
      overrides: { subject: 'voicemail +81 90 1234 5678' },
      expected: {
        conversationId: 'thread-1',
        senderAddress: 'sender@example.com',
        counterpartyTerm: null,
        extraTerm: '09012345678',
      },
    },
    {
      name: 'gmail without a subject phone number has no extra term',
      overrides: { subject: 'login notice', body: 'phone 090-1234-5678' },
      expected: {
        conversationId: 'thread-1',
        senderAddress: 'sender@example.com',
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
        senderAddress: 'sender@example.com',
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
        senderAddress: 'sender@example.com',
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
        senderAddress: 'sender@example.com',
        counterpartyTerm: null,
        extraTerm: null,
      },
    },
    {
      name: 'empty identifiers become null',
      overrides: { conversationId: '', senderAddress: '', subject: '' },
      expected: {
        conversationId: null,
        senderAddress: null,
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
      text: 'TRANBI 新着メッセージがあります',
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
        body: 'TRANBI 案件ID：S10001 ／ 交渉ルームID：B300001',
      }),
    );

    expect(terms).toContain('S10001');
  });
});
