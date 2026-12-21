import {
  invitationTimeRangeOf,
  invitationTitleOf,
  isCalendarReplySubject,
  isCalendarInvitationSubject,
  overlappingEventsOf,
  replyMeetingTitleOf,
  responderCommentOf,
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
      'Invitation from Google Calendar\nYou have accepted this invitation\nJoin with Google Meet',
      null,
    ],
    ['Please send the notes.', 'Please send the notes.'],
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
});

describe('isCalendarInvitationSubject', () => {
  it.each([
    ['Invitation: Weekly sync', true],
    ['New invitation: Weekly sync', true],
    ['Updated invitation: Weekly sync', true],
    ['Canceled event: Weekly sync', true],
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
    ['an own hold entry', '[HOLD] Weekly sync'],
    ['an own invitation entry', 'Weekly sync'],
  ])('ignores %s', (_name, title) => {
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
    ).toEqual([]);
  });

  it.each([
    {
      name: 'a hold entry for another meeting',
      title: '[HOLD] Other meeting',
      expected: true,
    },
    {
      name: 'a hold entry for the invitation meeting',
      title: '[HOLD] Weekly sync',
      expected: false,
    },
  ])('handles $name as an invitation overlap', ({ title, expected }) => {
    const event: OwnerCalendarEvent = {
      title,
      startIso: '2026-12-17T02:30:00Z',
      endIso: '2026-12-17T03:30:00Z',
    };
    expect(
      overlappingEventsOf({
        invitationTitle: 'Weekly sync',
        invitationRange: {
          startIso: '2026-12-17T02:30:00.000Z',
          endIso: '2026-12-17T03:30:00.000Z',
        },
        events: [event],
      }),
    ).toEqual(expected ? [event] : []);
  });
});
