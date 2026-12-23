import type { InboundMessage } from '../../entities/inboundMessage/InboundMessage';
import {
  MEETING_NOTES_SUBJECT_PREFIX,
  isMeetingNotesInboundMessage,
  meetingNameOfInboundMessage,
} from './inboundMeetingNotes';

const message = (
  channel: InboundMessage['channel'],
  subject: string,
): InboundMessage => ({
  messageId: 'synthetic-message',
  channel,
  conversationId: 'synthetic-conversation',
  senderAddress: 'sender@example.test',
  senderDisplayName: null,
  sentAtIso: '2026-12-23T00:00:00Z',
  subject,
  body: 'synthetic body',
  labelIds: [],
  isSentByMailbox: false,
});

describe('inbound meeting notes', () => {
  it('recognizes only Gmail subjects beginning with Notes:', () => {
    expect(MEETING_NOTES_SUBJECT_PREFIX).toBe('Notes:');
    expect(
      isMeetingNotesInboundMessage(
        message('gmail', " Notes: 'Atlas sync' 23 Dec 2026"),
      ),
    ).toBe(true);
    expect(
      isMeetingNotesInboundMessage(
        message('chat', "Notes: 'Atlas sync' 23 Dec 2026"),
      ),
    ).toBe(false);
    expect(
      isMeetingNotesInboundMessage(message('gmail', 'Re: Atlas sync')),
    ).toBe(false);
  });

  it.each([
    ["Notes: 'Atlas sync' 23 Dec 2026", 'Atlas sync'],
    ['Notes: ‘Atlas sync’ 23 Dec 2026', 'Atlas sync'],
    ['Notes: “Atlas sync” 23 Dec 2026', 'Atlas sync'],
    ['Notes: 「Atlas sync」 23 Dec 2026', 'Atlas sync'],
    ["Notes: 'Bob's ledger export' 3 Mar 2026", "Bob's ledger export"],
    ['Notes: Atlas sync 23 Dec 2026', null],
  ])('extracts the quoted meeting name from %s', (subject, expected) => {
    expect(meetingNameOfInboundMessage(message('gmail', subject))).toBe(
      expected,
    );
  });

  it('returns null for a non-notice message', () => {
    expect(
      meetingNameOfInboundMessage(message('chat', "Notes: 'Atlas sync'")),
    ).toBe(null);
  });
});
