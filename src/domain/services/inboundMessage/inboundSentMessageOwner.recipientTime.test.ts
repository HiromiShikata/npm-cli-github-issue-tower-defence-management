import type { SentMessage } from './inboundSentMessageOwner';
import {
  isSentMessageRecordedByRecipientAndTime,
  recipientRecordOwnerOf,
} from './inboundSentMessageOwner';

const sentMessage: SentMessage = {
  sentMessageId: 'sent-message-1',
  sentAtIso: '2026-12-24T07:18:51.000Z',
  recipientAddresses: ['recipient@example.com', 'second@example.net'],
};

describe('isSentMessageRecordedByRecipientAndTime', () => {
  it.each([
    {
      name: 'rejects a one-second time difference',
      text: 'recipient@example.com 2026-12-24T07:18:52Z',
      expected: false,
    },
    {
      name: 'rejects a different address',
      text: 'other@example.com 2026-12-24T07:18:51Z',
      expected: false,
    },
    {
      name: 'rejects a time without a recipient address',
      text: '2026-12-24T07:18:51Z',
      expected: false,
    },
    {
      name: 'matches an address case-insensitively',
      text: 'RECIPIENT@EXAMPLE.COM 2026-12-24T07:18:51Z',
      expected: true,
    },
    {
      name: 'rejects an address used as a longer address prefix',
      text: 'xrecipient@example.com 2026-12-24T07:18:51Z',
      expected: false,
    },
    {
      name: 'rejects an address used as a longer address suffix',
      text: 'recipient@example.com.au 2026-12-24T07:18:51Z',
      expected: false,
    },
    {
      name: 'matches any one of several recipients',
      text: 'second@example.net 2026-12-24T07:18:51Z',
      expected: true,
    },
  ])('$name', ({ text, expected }) => {
    expect(isSentMessageRecordedByRecipientAndTime(text, sentMessage)).toBe(
      expected,
    );
  });
});

describe('recipientRecordOwnerOf', () => {
  it.each([
    {
      name: 'returns nothing when no open task records the send',
      candidates: [],
      expected: null,
    },
    {
      name: 'returns the only recording task even when its completion time is unknown',
      candidates: [
        {
          issueUrl: 'https://github.com/example/tasks/issues/1',
          recordCompletedAtIso: '1970-01-01T00:00:00.000Z',
        },
      ],
      expected: 'https://github.com/example/tasks/issues/1',
    },
    {
      name: 'returns the task whose record was completed first when it is listed second',
      candidates: [
        {
          issueUrl: 'https://github.com/example/tasks/issues/2',
          recordCompletedAtIso: '2026-12-25T08:25:02Z',
        },
        {
          issueUrl: 'https://github.com/example/tasks/issues/1',
          recordCompletedAtIso: '2026-12-25T06:20:29Z',
        },
      ],
      expected: 'https://github.com/example/tasks/issues/1',
    },
    {
      name: 'returns nothing when two records were completed at the same instant',
      candidates: [
        {
          issueUrl: 'https://github.com/example/tasks/issues/1',
          recordCompletedAtIso: '2026-12-25T06:20:29Z',
        },
        {
          issueUrl: 'https://github.com/example/tasks/issues/2',
          recordCompletedAtIso: '2026-12-25T06:20:29Z',
        },
      ],
      expected: null,
    },
    {
      name: 'returns nothing when one of two completion times is unknown',
      candidates: [
        {
          issueUrl: 'https://github.com/example/tasks/issues/1',
          recordCompletedAtIso: 'not a time',
        },
        {
          issueUrl: 'https://github.com/example/tasks/issues/2',
          recordCompletedAtIso: '2026-12-25T06:20:29Z',
        },
      ],
      expected: null,
    },
  ])('$name', ({ candidates, expected }) => {
    expect(recipientRecordOwnerOf(candidates)).toBe(expected);
  });
});
