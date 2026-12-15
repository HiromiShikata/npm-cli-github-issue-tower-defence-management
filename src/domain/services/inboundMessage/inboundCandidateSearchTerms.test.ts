import type { InboundMessage } from '../../entities/inboundMessage/InboundMessage';

type CandidateSearchTerms = {
  conversationId: string | null;
  spaceId: string | null;
  phoneNumbers: string[];
  senderAddress: string | null;
};

const candidateSearchTermsOf = (
  messageValue: InboundMessage,
): CandidateSearchTerms =>
  jest
    .requireActual('./inboundCandidateSearchTerms')
    .candidateSearchTermsOf(messageValue);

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
      },
    },
    {
      name: 'normalises Japanese phone formats in subject and body',
      overrides: {
        subject: 'Call +81 90 1234 5678',
        body: 'Office (0312) 345-678 and 090-1111-2222',
      },
      expected: {
        conversationId: 'spaces/space-1/threads/thread-1',
        spaceId: 'spaces/space-1',
        phoneNumbers: ['09012345678', '0312345678', '09011112222'],
        senderAddress: 'sender@example.com',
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
      },
    },
  ])('$name', ({ overrides, expected }) => {
    expect(candidateSearchTermsOf(message(overrides))).toEqual(expected);
  });
});
