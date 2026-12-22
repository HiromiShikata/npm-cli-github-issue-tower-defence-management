import {
  invitationTimeRangeOf,
  invitationTitleOf,
  isCalendarReplySubject,
  isCalendarInvitationSubject,
  overlappingEventsOf,
  replyMeetingTitleOf,
  responderCommentOf,
  englishReplyNeedsReview,
  type OwnerCalendarEvent,
} from './inboundCalendarInvitationConflict';

describe('isCalendarReplySubject', () => {
  it.each([
    ['承諾: Weekly sync', true],
    ['辞退: Weekly sync', true],
    ['仮承諾: Weekly sync', true],
    ['Accepted: Weekly sync', true],
    ['Declined: Weekly sync', true],
    ['Tentatively accepted: Weekly sync', true],
    ['Weekly sync', false],
    ['Re: Accepted: Weekly sync', false],
    ['Invitation: Weekly sync', false],
  ])('returns %s for %s', (subject, expected) => {
    expect(isCalendarReplySubject(subject)).toBe(expected);
  });
});

describe('replyMeetingTitleOf', () => {
  it.each([
    [
      '承諾: Weekly sync @ Thu 17 Dec 2026 11am - 11:30am (GMT+9)',
      'Weekly sync',
    ],
    [
      'Accepted: Weekly sync @ Thu 17 Dec 2026 11am - 11:30am (GMT+9)',
      'Weekly sync',
    ],
    [
      '承諾: Weekly sync - 2026/12/23 (水) 18:00 ～ 18:30 (JST) (Someone)',
      'Weekly sync',
    ],
    [
      '承諾: Sync - part 2 - 2026/12/23 (水) 18:00 ～ 18:30 (JST) (Someone)',
      'Sync - part 2',
    ],
  ])('extracts %s as %s', (subject, expected) => {
    expect(replyMeetingTitleOf(subject)).toBe(expected);
  });
});

describe('responderCommentOf', () => {
  it.each([
    [
      [
        'someone@example.com has accepted this invitation.',
        'Please bring the draft.',
        '',
        'View all guest info',
      ].join('\n'),
      'Please bring the draft.',
    ],
    [
      'Invitation from Google Calendar\nYou have accepted this invitation\nJoin with Google Meet',
      null,
    ],
    ['Please send the notes.', null],
    ['  \n\t  ', null],
    [
      'https://example.com/details\nYou have accepted this invitation\nSee you there.',
      'See you there.',
    ],
    [
      [
        'Example Guest さんがこの招待を受諾しました。',
        'Example Company Meeting 60分 (Example Guest)',
        '2026/12/22 (火曜日) ⋅ 12:00 ～ 13:00',
        'Google Meet に参加する',
        'https://meet.example.com/abc-def',
        '電話で参加',
        'PIN: 1234567890',
        '予約者:',
        'Example Guest',
        'guest@example.com',
        '会社名',
        'Example Company Inc.',
        'お打ち合わせの準備のため、ご相談になりたいことをお書きください',
        '①Example reason',
        '②Example follow-up',
        '',
        'Example Company の担当の Example Host が、Google Meet でお話を伺います。',
        'キャンセルまたは別の予定を予約',
        'https://calendar.example.com/booking',
      ].join('\n'),
      '①Example reason\n②Example follow-up',
    ],
    [
      [
        'Example Guest さんがこの招待を受諾しました。',
        'Example Company Meeting 60分 (Example Guest)',
        '2026/12/22 (火曜日) ⋅ 12:00 ～ 13:00',
        'Google Meet に参加する',
        'https://meet.example.com/abc-def',
        '電話で参加',
        'PIN: 1234567890',
        '予約者:',
        'Example Guest',
        'guest@example.com',
        '会社名',
        'Example Company Inc.',
        'お打ち合わせの準備のため、ご相談になりたいことをお書きください',
        'Example Company の担当の Example Host が、Google Meet でお話を伺います。',
        'キャンセルまたは別の予定を予約',
        'https://calendar.example.com/booking',
      ].join('\n'),
      null,
    ],
    [
      [
        'Example Guest さんがこの招待を受諾しました。',
        'Example Company Meeting 60分 (Example Guest)',
        '2026/12/22 (火曜日) ⋅ 12:00 ～ 13:00',
        'Google Meet に参加する',
        'https://meet.example.com/abc-def',
        '電話で参加',
        'PIN: 1234567890',
        '予約者:',
        'Example Guest',
        'guest@example.com',
        '会社名',
        'Example Company Inc.',
        'Example Company の担当の Example Host が、Google Meet でお話を伺います。',
        'キャンセルまたは別の予定を予約',
        'https://calendar.example.com/booking',
      ].join('\n'),
      null,
    ],
  ])('returns %s as %s', (body, expected) => {
    expect(responderCommentOf(body)).toBe(expected);
  });

  it('does not return an English comment after a blank line', () => {
    const body = [
      'someone@example.com has accepted this invitation.',
      '',
      'Please bring the draft.',
      '',
      'View all guest info',
    ].join('\n');

    expect(responderCommentOf(body)).toBeNull();
  });
});

describe('englishReplyNeedsReview', () => {
  it.each([
    {
      name: 'finds unknown text after a blank line before the footer',
      body: [
        'someone@example.com has accepted this invitation.',
        '',
        'Please bring the draft.',
        '',
        'View all guest info',
      ].join('\n'),
      expected: true,
    },
    {
      name: 'finds an unknown event title after a blank line',
      body: [
        'someone@example.com has accepted this invitation.',
        '',
        'Weekly sync',
        'Wed Dec 23, 2026 10am - 11am',
      ].join('\n'),
      expected: true,
    },
    {
      name: 'ignores known URL email and standard lines after a blank line',
      body: [
        'someone@example.com has accepted this invitation.',
        '',
        'https://calendar.example.com/invite',
        'guest@example.com',
        'View all guest info',
      ].join('\n'),
      expected: false,
    },
    {
      name: 'returns false without an English status line',
      body: 'ゲストさんがこの招待を承諾しました。\n\nWeekly sync',
      expected: false,
    },
    {
      name: 'returns false for a direct English comment without a blank line',
      body: [
        'someone@example.com has accepted this invitation.',
        'Please bring the draft.',
        '',
        'View all guest info',
      ].join('\n'),
      expected: false,
    },
  ])('$name', ({ body, expected }) => {
    expect(englishReplyNeedsReview(body)).toBe(expected);
  });
});

describe('responderCommentOf Japanese calendar reply layouts', () => {
  it.each([
    {
      name: 'does not treat the Japanese event details as a comment without a blank line',
      body: [
        'Example Guestさんがこの招待を承諾しました。',
        '定例会議',
        '2026/12/22 (火) 12:00 ～ 13:00',
        'Google Meet に参加する',
        'https://meet.example.com/x',
        'Example Guest - guest@example.com',
      ].join('\n'),
      expected: null,
    },
    {
      name: 'keeps a responder comment before the Japanese event details without a blank line',
      body: [
        'Example Guestさんがこの招待を承諾しました。',
        'Note: bring the draft',
        '定例会議',
        '2026/12/22 (火) 12:00 ～ 13:00',
        'Google Meet に参加する',
        'https://meet.example.com/x',
        'Example Guest - guest@example.com',
      ].join('\n'),
      expected: 'Note: bring the draft',
    },
    {
      name: 'does not treat the Japanese event details as a comment',
      body: [
        'Example Guestさんがこの招待を承諾しました。',
        '',
        '定例会議',
        '2026/12/22 (火) 12:00 ～ 13:00',
        'Google Meet に参加する',
        'https://meet.example.com/x',
        'Example Guest - guest@example.com',
      ].join('\n'),
      expected: null,
    },
    {
      name: 'keeps a colon-containing responder comment',
      body: [
        'Example Guestさんがこの招待を承諾しました。',
        '',
        'Note: bring the draft',
        '定例会議',
        '2026/12/22 (火) 12:00 ～ 13:00',
        'Google Meet に参加する',
        'https://meet.example.com/x',
        'Example Guest - guest@example.com',
      ].join('\n'),
      expected: 'Note: bring the draft',
    },
    {
      name: 'keeps a free-text responder comment',
      body: [
        'Example Guestさんがこの招待を承諾しました。',
        '',
        '当日は資料を持参します。',
        '定例会議',
        '2026/12/22 (火) 12:00 ～ 13:00',
        'Google Meet に参加する',
        'https://meet.example.com/x',
        'Example Guest - guest@example.com',
      ].join('\n'),
      expected: '当日は資料を持参します。',
    },
    {
      name: 'keeps a responder comment containing a Japanese date-like token',
      body: [
        'Example Guestさんがこの招待を承諾しました。',
        '',
        '来週(月)の午後にお伺いします。',
        '定例会議',
        '2026/12/22 (火) 12:00 ～ 13:00',
        'Google Meet に参加する',
        'https://meet.example.com/x',
        'Example Guest - guest@example.com',
      ].join('\n'),
      expected: '来週(月)の午後にお伺いします。',
    },
    {
      name: 'keeps a responder comment containing a time range',
      body: [
        'Example Guestさんがこの招待を承諾しました。',
        '',
        '10:00-11:00 で大丈夫です。',
        '定例会議',
        '2026/12/22 (火) 12:00 ～ 13:00',
        'Google Meet に参加する',
        'https://meet.example.com/x',
        'Example Guest - guest@example.com',
      ].join('\n'),
      expected: '10:00-11:00 で大丈夫です。',
    },
    {
      name: 'keeps a responder comment containing a URL',
      body: [
        'Example Guestさんがこの招待を承諾しました。',
        '',
        'Example comment see https://meet.example.com/x for the draft',
        '定例会議',
        '2026/12/22 (火) 12:00 ～ 13:00',
        'Google Meet に参加する',
        'https://meet.example.com/x',
        'Example Guest - guest@example.com',
      ].join('\n'),
      expected: 'Example comment see https://meet.example.com/x for the draft',
    },
    {
      name: 'keeps a responder comment containing an email address',
      body: [
        'Example Guestさんがこの招待を承諾しました。',
        '',
        '連絡は guest@example.com まで',
        '定例会議',
        '2026/12/22 (火) 12:00 ～ 13:00',
        'Google Meet に参加する',
        'https://meet.example.com/x',
        'Example Guest - guest@example.com',
      ].join('\n'),
      expected: '連絡は guest@example.com まで',
    },
    {
      name: 'keeps a responder comment before a timezone-suffixed date line',
      body: [
        'Example Guestさんがこの招待を承諾しました。',
        '',
        '連絡は後ほど送ります。',
        '定例会議',
        '2026/12/22 (火) 12:00 ～ 13:00 (JST)',
        'Google Meet に参加する',
        'https://meet.example.com/x',
        'Example Guest - guest@example.com',
      ].join('\n'),
      expected: '連絡は後ほど送ります。',
    },
    {
      name: 'does not treat an event-detail URL between status and title as a comment',
      body: [
        'Example Guestさんがこの招待を承諾しました。',
        'https://meet.example.com/x',
        '定例会議',
        '2026/12/22 (火) 12:00 ～ 13:00',
        'Google Meet に参加する',
        'Example Guest - guest@example.com',
      ].join('\n'),
      expected: null,
    },
    {
      name: 'does not treat labelled event lines as a comment',
      body: [
        'Example Guestさんがこの招待を承諾しました。',
        '',
        '場所: オンライン',
        '招待者: Example Guest',
        '出席者: Example Guest',
        '日時: 2026/12/22 (火) 12:00 ～ 13:00',
        '参加者: Example Guest',
        '主催者: Example Guest',
        'Where: https://meet.example.com/x',
        'Organizer: Example Guest',
        '定例会議',
      ].join('\n'),
      expected: null,
    },
  ])('$name', ({ body, expected }) => {
    expect(responderCommentOf(body)).toBe(expected);
  });

  it('returns null for a body with no status sentence', () => {
    const body = [
      'Sounds good, I will join.',
      '',
      'Weekly sync @ Thu 17 Dec 2026 11am - 11:30am (GMT+9)',
      'Example Guest - guest@example.com',
    ].join('\n');

    expect(responderCommentOf(body)).toBeNull();
  });

  it('returns null for the observed live Japanese reply layout', () => {
    const body = [
      'Example Guestさんがこの招待を承諾しました。',
      '',
      '定例会議',
      '2026/12/22 (火) ⋅ 12:00 ～ 13:00',
      'Google Meet',
      'Google Meet に参加する',
      'https://meet.example.com/x',
      '',
      '場所',
      'https://meet.example.com/room',
      '',
      '参加者',
      'Example Guest',
      'guest@example.com',
      '',
      'Example footer text',
    ].join('\n');

    expect(responderCommentOf(body)).toBeNull();
  });
});

describe('isCalendarInvitationSubject', () => {
  it.each([
    ['Invitation: Weekly sync', true],
    ['New invitation: Weekly sync', true],
    ['Updated invitation: Weekly sync', true],
    ['Canceled event: Weekly sync', true],
    ['招待: 定例 - 2026/12/17 (木) 11:00 ～ 11:30 (JST) (someone)', true],
    [
      '招待 - 更新: 定例 - 2026/12/17 (木) 11:00 ～ 11:30 (JST) (someone)',
      true,
    ],
    [
      '予定のキャンセル: 定例 - 2026/12/17 (木) 11:00 ～ 11:30 (JST) (someone)',
      true,
    ],
    [
      '更新された招待: 定例 - 2026/12/17 (木) 11:00 ～ 11:30 (JST) (someone)',
      true,
    ],
    [
      'キャンセルされた予定: 定例 - 2026/12/17 (木) 11:00 ～ 11:30 (JST) (someone)',
      true,
    ],
    ['招待状: 定例 - 2026/12/17 (木) 11:00 ～ 11:30 (JST) (someone)', true],
    [
      '更新された招待 Example weekly sync - 2026/12/23 (水) 10:00 ～ 11:00 (JST)',
      true,
    ],
    ['招待状 Example weekly sync - 2026/12/23 (水) 10:00 ～ 11:00 (JST)', true],
    [
      'キャンセルされた予定 Example weekly sync - 2026/12/23 (水) 10:00 ～ 11:00 (JST)',
      true,
    ],
    ['招待状にメモが追加されました', false],
    ['招待状を確認してください', false],
    ['Weekly sync', false],
    ['Re: Invitation: Weekly sync', false],
  ])('returns %s for %s', (subject, expected) => {
    expect(isCalendarInvitationSubject(subject)).toBe(expected);
  });
});

describe('invitationTitleOf', () => {
  it.each([
    [
      'Invitation: Weekly sync @ Thu 17 Dec 2026 11am - 11:30am (GMT+9) (someone)',
      'Weekly sync',
    ],
    [
      'New invitation: Weekly sync @ Thu 17 Dec 2026 11am - 11:30am (GMT+9) (someone)',
      'Weekly sync',
    ],
    [
      'Updated invitation: Weekly sync @ Thu 17 Dec 2026 11am - 11:30am (GMT+9) (someone)',
      'Weekly sync',
    ],
    [
      'Canceled event: Weekly sync @ Thu 17 Dec 2026 11am - 11:30am (GMT+9) (someone)',
      'Weekly sync',
    ],
    [
      '招待: (仮)七海定例 - 2026/12/17 (木) 11:00 ～ 11:30 (JST) (someone)',
      '(仮)七海定例',
    ],
    [
      '招待 - 更新: 定例 - 毎週 11:00～11:30 金曜日 (JST) (someone)',
      '定例 - 毎週 11:00～11:30 金曜日 (JST) (someone)',
    ],
    [
      '更新された招待 Example weekly sync - 2026/12/23 (水) 10:00 ～ 11:00 (JST)',
      'Example weekly sync',
    ],
    [
      '招待状 Example weekly sync - 2026/12/23 (水) 10:00 ～ 11:00 (JST)',
      'Example weekly sync',
    ],
    [
      'キャンセルされた予定 Example weekly sync - 2026/12/23 (水) 10:00 ～ 11:00 (JST)',
      'Example weekly sync',
    ],
  ])('extracts %s as %s', (subject, expected) => {
    expect(invitationTitleOf(subject)).toBe(expected);
  });
});

describe('invitationTimeRangeOf', () => {
  it.each([
    [
      'Invitation: Weekly sync @ Thu 17 Dec 2026 11am - 11:30am (GMT+9) (someone)',
      {
        startIso: '2026-12-17T02:00:00.000Z',
        endIso: '2026-12-17T02:30:00.000Z',
      },
    ],
    [
      'Invitation: Weekly sync @ Thu 17 Dec 2026 11am - 11:30am (GMT-00:30) (someone)',
      {
        startIso: '2026-12-17T11:30:00.000Z',
        endIso: '2026-12-17T12:00:00.000Z',
      },
    ],
    [
      '招待: 定例 - 2026/12/17 (木) 11:00 ～ 11:30 (JST) (someone)',
      {
        startIso: '2026-12-17T02:00:00.000Z',
        endIso: '2026-12-17T02:30:00.000Z',
      },
    ],
    ['招待: 定例 - 毎週 11:00～11:30 金曜日 (JST) (someone)', null],
    [
      '招待: 定例 - 2026年12月17日 (木) 午後9時 ～ 午後9時 (JST) (someone)',
      null,
    ],
    ['Invitation: Weekly sync', null],
    ['Invitation: Weekly sync @ not a calendar time', null],
  ])('parses %s', (subject, expected) => {
    expect(invitationTimeRangeOf(subject)).toEqual(expected);
  });
});

describe('overlappingEventsOf', () => {
  const invitationRange = {
    startIso: '2026-12-17T02:00:00.000Z',
    endIso: '2026-12-17T02:30:00.000Z',
  };

  it.each([
    {
      name: 'overlaps at the start',
      event: {
        title: 'Team review',
        startIso: '2026-12-17T01:59:00Z',
        endIso: '2026-12-17T02:01:00Z',
      },
      expected: true,
    },
    {
      name: 'touches the start boundary',
      event: {
        title: 'Team review',
        startIso: '2026-12-17T01:30:00Z',
        endIso: '2026-12-17T02:00:00Z',
      },
      expected: false,
    },
    {
      name: 'touches the end boundary',
      event: {
        title: 'Team review',
        startIso: '2026-12-17T02:30:00Z',
        endIso: '2026-12-17T03:00:00Z',
      },
      expected: false,
    },
    {
      name: 'is fully inside the range',
      event: {
        title: 'Team review',
        startIso: '2026-12-17T02:05:00Z',
        endIso: '2026-12-17T02:20:00Z',
      },
      expected: true,
    },
  ])('handles $name', ({ event, expected }) => {
    expect(
      overlappingEventsOf({
        invitationTitle: 'Weekly sync',
        invitationRange,
        events: [event],
      }),
    ).toEqual(expected ? [event] : []);
  });

  it.each([
    {
      name: 'the own entry only',
      title: 'Weekly sync',
      expected: false,
    },
    {
      name: 'the own hold entry only',
      title: '[HOLD] Weekly sync',
      expected: false,
    },
    {
      name: 'another hold entry',
      title: '[HOLD] Other',
      expected: true,
    },
    {
      name: 'the own mirrored hold entry',
      title: '[HOLD] mirror@example.com Weekly sync',
      expected: false,
    },
    {
      name: 'the own mirrored entry without a hold prefix',
      title: 'mirror@example.com Weekly sync',
      expected: false,
    },
    {
      name: 'a hold entry with extra title text',
      title: '[HOLD] Weekly sync extra',
      expected: true,
    },
  ])(
    'counts only other overlapping entries for $name',
    ({ title, expected }) => {
      const event: OwnerCalendarEvent = {
        title,
        startIso: '2026-12-17T02:05:00Z',
        endIso: '2026-12-17T02:20:00Z',
      };
      expect(
        overlappingEventsOf({
          invitationTitle: 'Weekly sync',
          invitationRange,
          events: [event],
        }),
      ).toEqual(expected ? [event] : []);
    },
  );
});
