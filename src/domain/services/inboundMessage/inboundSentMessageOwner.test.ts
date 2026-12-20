type SentMessage = {
  sentMessageId: string;
  sentAtIso: string;
};

import {
  mentionsSentMessageId,
  sentMessageOwnersOf,
  type SentMessageMention,
} from './inboundSentMessageOwner';

describe('mentionsSentMessageId', () => {
  it.each([
    {
      name: 'accepts free-form formats',
      text: '| Gmail のメッセージ | a1b2c3d4e5f60003 |',
      sentMessageId: 'a1b2c3d4e5f60003',
      expected: true,
    },
    {
      name: 'accepts a thread table without a sent row',
      text: '| スレッド | a1b2c3d4e5f60004 |',
      sentMessageId: 'a1b2c3d4e5f60004',
      expected: true,
    },
    {
      name: 'accepts prose with backticks',
      text: 'スレッド ID は `a1b2c3d4e5f60004` です。',
      sentMessageId: 'a1b2c3d4e5f60004',
      expected: true,
    },
    {
      name: 'accepts prose with a sent message id',
      text: '送信済みのメッセージ a1b2c3d4e5f60005',
      sentMessageId: 'a1b2c3d4e5f60005',
      expected: true,
    },
    {
      name: 'accepts Gmail thread and message labels',
      text: '| Gmail スレッド ID | `a1b2c3d4e5f60006` |',
      sentMessageId: 'a1b2c3d4e5f60006',
      expected: true,
    },
    {
      name: 'accepts Gmail message labels',
      text: '| Gmail メッセージ ID | `a1b2c3d4e5f60007` |',
      sentMessageId: 'a1b2c3d4e5f60007',
      expected: true,
    },
    {
      name: 'accepts a Gmail id in a free-form table',
      text: '| example recipient email | Gmail id a1b2c3d4e5f60008、SENT |',
      sentMessageId: 'a1b2c3d4e5f60008',
      expected: true,
    },
    {
      name: 'rejects an id embedded in a longer token',
      text: 'xa1b2c3d4e5f60001y',
      sentMessageId: 'a1b2c3d4e5f60001',
      expected: false,
    },
    {
      name: 'rejects a sixteen digit part of a seventeen hex token',
      text: '0a1b2c3d4e5f60001',
      sentMessageId: 'a1b2c3d4e5f60001',
      expected: false,
    },
  ])('$name', ({ text, sentMessageId, expected }) => {
    expect(mentionsSentMessageId(text, sentMessageId)).toBe(expected);
  });
});

describe('sentMessageOwnersOf', () => {
  const sentMessage: SentMessage = {
    sentMessageId: 'a1b2c3d4e5f60001',
    sentAtIso: '2026-12-20T00:00:00Z',
  };

  it.each([
    {
      name: 'selects a recorder three minutes after sending',
      mentions: [
        {
          issueUrl: 'https://github.com/example/tasks/issues/101',
          mentionedAtIso: '2026-12-20T00:03:00Z',
        },
      ],
      expected: ['https://github.com/example/tasks/issues/101'],
    },
    {
      name: 'selects both recorders within the window',
      mentions: [
        {
          issueUrl: 'https://github.com/example/tasks/issues/101',
          mentionedAtIso: '2026-12-20T00:03:00Z',
        },
        {
          issueUrl: 'https://github.com/example/tasks/issues/102',
          mentionedAtIso: '2026-12-20T00:10:00Z',
        },
      ],
      expected: [
        'https://github.com/example/tasks/issues/101',
        'https://github.com/example/tasks/issues/102',
      ],
    },
    {
      name: 'includes the exact boundary and excludes a later mention',
      mentions: [
        {
          issueUrl: 'https://github.com/example/tasks/issues/101',
          mentionedAtIso: '2026-12-20T01:00:00Z',
        },
        {
          issueUrl: 'https://github.com/example/tasks/issues/102',
          mentionedAtIso: '2026-12-20T01:01:00Z',
        },
      ],
      expected: ['https://github.com/example/tasks/issues/101'],
    },
    {
      name: 'does not select a later quoting task after an in-window recorder',
      mentions: [
        {
          issueUrl: 'https://github.com/example/tasks/issues/101',
          mentionedAtIso: '2026-12-20T00:03:00Z',
        },
        {
          issueUrl: 'https://github.com/example/tasks/issues/102',
          mentionedAtIso: '2026-12-20T03:00:00Z',
        },
      ],
      expected: ['https://github.com/example/tasks/issues/101'],
    },
    {
      name: 'drops the earlier fallback when a task mentioned the id in the window',
      mentions: [
        {
          issueUrl: 'https://github.com/example/tasks/issues/101',
          mentionedAtIso: '2026-12-01T00:00:00Z',
        },
        {
          issueUrl: 'https://github.com/example/tasks/issues/102',
          mentionedAtIso: '2026-12-20T00:10:00Z',
        },
      ],
      expected: ['https://github.com/example/tasks/issues/102'],
    },
    {
      name: 'uses the earliest mention as fallback when none is in the window',
      mentions: [
        {
          issueUrl: 'https://github.com/example/tasks/issues/102',
          mentionedAtIso: '2026-12-20T03:00:00Z',
        },
        {
          issueUrl: 'https://github.com/example/tasks/issues/101',
          mentionedAtIso: '2026-12-20T02:00:00Z',
        },
      ],
      expected: ['https://github.com/example/tasks/issues/101'],
    },
    {
      name: 'excludes a pre-send mention from the window but keeps fallback',
      mentions: [
        {
          issueUrl: 'https://github.com/example/tasks/issues/101',
          mentionedAtIso: '2026-12-19T23:59:00Z',
        },
        {
          issueUrl: 'https://github.com/example/tasks/issues/102',
          mentionedAtIso: '2026-12-20T03:00:00Z',
        },
      ],
      expected: ['https://github.com/example/tasks/issues/101'],
    },
  ])('$name', ({ mentions, expected }) => {
    expect(
      sentMessageOwnersOf(
        [sentMessage],
        mentions.map((mention) => ({
          ...mention,
          sentMessageId: sentMessage.sentMessageId,
        })),
      ),
    ).toEqual(expected);
  });

  it('decides sent messages independently and returns sorted, de-duplicated owners', () => {
    const sentMessages: SentMessage[] = [
      sentMessage,
      { sentMessageId: 'a1b2c3d4e5f60002', sentAtIso: '2026-12-20T02:00:00Z' },
    ];
    const mentions: SentMessageMention[] = [
      {
        sentMessageId: 'a1b2c3d4e5f60001',
        issueUrl: 'https://github.com/example/tasks/issues/102',
        mentionedAtIso: '2026-12-20T00:03:00Z',
      },
      {
        sentMessageId: 'a1b2c3d4e5f60001',
        issueUrl: 'https://github.com/example/tasks/issues/101',
        mentionedAtIso: '2026-12-20T00:10:00Z',
      },
      {
        sentMessageId: 'a1b2c3d4e5f60002',
        issueUrl: 'https://github.com/example/tasks/issues/101',
        mentionedAtIso: '2026-12-20T02:03:00Z',
      },
      {
        sentMessageId: 'a1b2c3d4e5f60002',
        issueUrl: 'https://github.com/example/tasks/issues/103',
        mentionedAtIso: '2026-12-20T03:01:00Z',
      },
    ];
    expect(sentMessageOwnersOf(sentMessages, mentions)).toEqual([
      'https://github.com/example/tasks/issues/101',
      'https://github.com/example/tasks/issues/102',
    ]);
  });
});
