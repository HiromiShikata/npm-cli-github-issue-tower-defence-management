import type { InboundMessage } from '../../entities/inboundMessage/InboundMessage';
import { candidateSearchTermsOf } from './inboundCandidateSearchTerms';

const message = (overrides: Partial<InboundMessage> = {}): InboundMessage => ({
  messageId: 'm1',
  channel: 'gmail',
  conversationId: 'spaces/space-1/threads/thread-1',
  senderAddress: 'sender@example.com',
  senderDisplayName: null,
  sentAtIso: '2026-12-15T00:00:00Z',
  subject: 'subject',
  body: 'body',
  labelIds: [],
  isSentByMailbox: false,
  ...overrides,
});

describe('candidateSearchTermsOf', () => {
  it.each([
    {
      name: 'extracts a space from a threaded conversation id',
      overrides: {},
      expected: {
        conversationId: 'spaces/space-1/threads/thread-1',
        spaceId: 'spaces/space-1',
        phoneNumbers: [],
        senderAddress: 'sender@example.com',
        senderDisplayName: null,
      },
    },
    {
      name: 'extracts a space without a thread',
      overrides: { conversationId: 'spaces/space-2' },
      expected: {
        conversationId: 'spaces/space-2',
        spaceId: 'spaces/space-2',
        phoneNumbers: [],
        senderAddress: 'sender@example.com',
        senderDisplayName: null,
      },
    },
    {
      name: 'returns null for empty identifiers and unrelated conversations',
      overrides: { conversationId: '', senderAddress: ' ', subject: 'x' },
      expected: {
        conversationId: null,
        spaceId: null,
        phoneNumbers: [],
        senderAddress: ' ',
        senderDisplayName: null,
      },
    },
    {
      name: 'normalises phone formats in the subject and ignores body numbers',
      overrides: {
        subject: 'Call +81 90 1234 5678',
        body: 'Office (0312) 345-678 and 090-1111-2222',
      },
      expected: {
        conversationId: 'spaces/space-1/threads/thread-1',
        spaceId: 'spaces/space-1',
        phoneNumbers: ['09012345678'],
        senderAddress: 'sender@example.com',
        senderDisplayName: null,
      },
    },
    {
      name: 'ignores long digit runs and keeps only three unique numbers',
      overrides: {
        subject:
          '1234567890123456 0312345678 0312345678 09012345678 08012345678 07012345678',
      },
      expected: {
        conversationId: 'spaces/space-1/threads/thread-1',
        spaceId: 'spaces/space-1',
        phoneNumbers: ['0312345678', '09012345678', '08012345678'],
        senderAddress: 'sender@example.com',
        senderDisplayName: null,
      },
    },
    {
      name: 'trims a display name when it is distinct and at least two characters',
      overrides: { senderDisplayName: '  Fictional Sender  ' },
      expected: {
        conversationId: 'spaces/space-1/threads/thread-1',
        spaceId: 'spaces/space-1',
        phoneNumbers: [],
        senderAddress: 'sender@example.com',
        senderDisplayName: 'Fictional Sender',
      },
    },
    ...[
      { name: 'empty display name', senderDisplayName: '' },
      { name: 'whitespace display name', senderDisplayName: '   ' },
      { name: 'one-character display name', senderDisplayName: 'X' },
      {
        name: 'display name equal to sender address',
        senderDisplayName: 'sender@example.com',
      },
    ].map(({ name, senderDisplayName }) => ({
      name: `${name} becomes null`,
      overrides: { senderDisplayName },
      expected: {
        conversationId: 'spaces/space-1/threads/thread-1',
        spaceId: 'spaces/space-1',
        phoneNumbers: [],
        senderAddress: 'sender@example.com',
        senderDisplayName: null,
      },
    })),
  ])('$name', ({ overrides, expected }) => {
    expect(candidateSearchTermsOf(message(overrides))).toEqual(expected);
  });
});
