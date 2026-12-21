import {
  invitationTimeRangeOf,
  invitationTitleOf,
  isCalendarInvitationSubject,
  overlappingEventsOf,
  type OwnerCalendarEvent,
} from './inboundCalendarInvitationConflict';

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
    ['an own hold entry', '[HOLD] Focus block'],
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
});
