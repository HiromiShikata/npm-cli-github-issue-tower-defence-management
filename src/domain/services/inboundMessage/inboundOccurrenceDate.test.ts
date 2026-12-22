import type {
  CandidateTask,
  InboundMessage,
} from '../../entities/inboundMessage/InboundMessage';
import { isCandidateForInboundOccurrenceDate } from './inboundOccurrenceDate';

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
