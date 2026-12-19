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
      text: '| タイミーへのメール | Gmail id a1b2c3d4e5f60008、SENT |',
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
  it('chooses the earliest mention per sent id, breaks ties by issue URL, deduplicates, and sorts', () => {
    const mentions: SentMessageMention[] = [
      {
        sentMessageId: 'S1',
        issueUrl: 'https://github.com/o/r/issues/2',
        mentionedAtIso: '2026-12-19T00:00:00Z',
      },
      {
        sentMessageId: 'S1',
        issueUrl: 'https://github.com/o/r/issues/1',
        mentionedAtIso: '2026-12-19T00:00:00Z',
      },
      {
        sentMessageId: 'S2',
        issueUrl: 'https://github.com/o/r/issues/3',
        mentionedAtIso: '2026-12-18T00:00:00Z',
      },
      {
        sentMessageId: 'S2',
        issueUrl: 'https://github.com/o/r/issues/4',
        mentionedAtIso: '2026-12-17T00:00:00Z',
      },
      {
        sentMessageId: 'S3',
        issueUrl: 'https://github.com/o/r/issues/2',
        mentionedAtIso: '2026-12-20T00:00:00Z',
      },
    ];
    expect(sentMessageOwnersOf(mentions)).toEqual([
      'https://github.com/o/r/issues/1',
      'https://github.com/o/r/issues/2',
      'https://github.com/o/r/issues/4',
    ]);
  });

  it('ignores sent ids without mentions', () => {
    expect(sentMessageOwnersOf([])).toEqual([]);
  });
});
