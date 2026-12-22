import type {
  CandidateTask,
  InboundMessage,
} from '../../entities/inboundMessage/InboundMessage';
import {
  isCandidateForInboundOccurrenceDate,
  isConversationCandidateForInboundOccurrenceDate,
} from './inboundOccurrenceDate';

const message: InboundMessage = {
  messageId: 'm1',
  channel: 'gmail',
  conversationId: 'conversation-1',
  senderAddress: 'sender@example.com',
  sentAtIso: '2026-12-22T08:33:00Z',
  subject: 'New message',
  body: 'Message body',
  labelIds: [],
  isSentByMailbox: false,
  senderDisplayName: null,
};

const task = (title: string): CandidateTask => ({
  issueUrl: 'https://github.com/example-owner/example-tasks/issues/101',
  title,
});

describe('isCandidateForInboundOccurrenceDate', () => {
  it.each([
    {
      subject: "Notes: 'Weekly sync' 22 Dec 2026",
      title: 'Review open questions',
      expected: false,
    },
    {
      subject: "Notes: 'Weekly sync' 22 Dec 2026",
      title: 'Weekly sync 2026-12-22 minutes',
      expected: true,
    },
    {
      subject: "Notes: 'Weekly sync' 22 Dec 2026",
      title: 'Weekly sync 2026-12-21 minutes',
      expected: false,
    },
    {
      subject: 'Re: Quote confirmation',
      title: 'Quote follow-up items',
      expected: true,
    },
    {
      subject: 'Re: Quote confirmation',
      title: 'Quote meeting 2026-12-21 minutes',
      expected: true,
    },
    {
      subject: 'Invitation: Weekly sync @ Wed 23 Dec 2026 6pm - 6:30pm (GMT+9)',
      title: 'Weekly sync notes',
      expected: true,
    },
    {
      subject: 'Re: Weekly sync 22 Dec 2026',
      title: 'Weekly sync notes',
      expected: true,
    },
    {
      subject: 'Invitation: Weekly sync @ Wed 23 Dec 2026 6pm - 6:30pm (GMT+9)',
      title: 'Weekly sync 2026-12-21',
      expected: false,
    },
  ])(
    'returns $expected for subject "$subject" and candidate title "$title"',
    ({ subject, title, expected }) => {
      expect(
        isCandidateForInboundOccurrenceDate(
          { ...message, subject },
          task(title),
        ),
      ).toBe(expected);
    },
  );
});

describe('isConversationCandidateForInboundOccurrenceDate', () => {
  it.each([
    {
      subject: "Notes: 'Weekly sync' 22 Dec 2026",
      title: 'Weekly sync notes',
      expected: true,
    },
    {
      subject: "Notes: 'Weekly sync' 22 Dec 2026",
      title: 'Weekly sync 2026-12-22 notes',
      expected: true,
    },
    {
      subject: "Notes: 'Weekly sync' 22 Dec 2026",
      title: 'Weekly sync 2026-12-21 notes',
      expected: false,
    },
    {
      subject: 'Weekly sync update',
      title: 'Weekly sync 2026-12-22 notes',
      expected: true,
    },
  ])(
    'returns $expected for subject "$subject" and candidate title "$title"',
    ({ subject, title, expected }) => {
      expect(
        isConversationCandidateForInboundOccurrenceDate(
          { ...message, subject },
          task(title),
        ),
      ).toBe(expected);
    },
  );
});
