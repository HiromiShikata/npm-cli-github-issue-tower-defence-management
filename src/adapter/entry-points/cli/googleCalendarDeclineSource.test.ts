import {
  calendarEventToInput,
  GoogleCalendarDeclineSource,
} from './googleCalendarDeclineSource';

describe('calendarEventToInput', () => {
  it('maps event and attendee fields', () => {
    expect(
      calendarEventToInput({
        id: 'event-1',
        summary: 'Fictional review',
        status: 'confirmed',
        start: { dateTime: '2026-12-29T10:00:00Z' },
        attendees: [
          {
            email: 'guest@example.test',
            displayName: 'Guest',
            responseStatus: 'declined',
            comment: 'Unavailable',
            self: false,
            organizer: false,
          },
        ],
      }),
    ).toEqual({
      id: 'event-1',
      summary: 'Fictional review',
      status: 'confirmed',
      startDateTimeIso: '2026-12-29T10:00:00Z',
      attendees: [
        {
          email: 'guest@example.test',
          displayName: 'Guest',
          responseStatus: 'declined',
          comment: 'Unavailable',
          self: false,
          organizer: false,
        },
      ],
    });
  });

  it('maps an all-day event to a null date-time', () => {
    expect(
      calendarEventToInput({ id: 'event-2', start: { date: '2026-12-30' } }),
    ).toMatchObject({ id: 'event-2', startDateTimeIso: null });
  });
});

describe('GoogleCalendarDeclineSource', () => {
  it('paginates event list requests', async () => {
    const requests: unknown[] = [];
    let call = 0;
    const source = new GoogleCalendarDeclineSource(
      {
        calendarId: 'primary-calendar',
        delegatedUserEmail: 'calendar.user@example.test',
        serviceAccountKeyFilePath: '/tmp/service-account.json',
      },
      () => ({
        events: {
          list: async (request) => {
            requests.push(request);
            call += 1;
            return {
              data:
                call === 1
                  ? {
                      items: [
                        {
                          id: 'event-1',
                          start: { dateTime: '2026-12-29T10:00:00Z' },
                        },
                      ],
                      nextPageToken: 'next',
                    }
                  : {
                      items: [
                        {
                          id: 'event-2',
                          start: { dateTime: '2026-12-30T10:00:00Z' },
                        },
                      ],
                    },
            };
          },
        },
      }),
      () => undefined,
    );
    await expect(
      source.listUpcomingEvents({
        nowIso: '2026-12-28T00:00:00Z',
        lookAheadDays: 2,
      }),
    ).resolves.toHaveLength(2);
    expect(requests).toEqual([
      expect.objectContaining({
        calendarId: 'primary-calendar',
        timeMin: '2026-12-28T00:00:00Z',
        timeMax: '2026-12-30T00:00:00.000Z',
        singleEvents: true,
        orderBy: 'startTime',
        showDeleted: false,
        pageToken: undefined,
      }),
      expect.objectContaining({ pageToken: 'next' }),
    ]);
  });

  it('sends every event list request with a timeout, so a request that never settles fails instead of blocking later polls', async () => {
    const requestOptions: unknown[] = [];
    const source = new GoogleCalendarDeclineSource(
      {
        calendarId: 'primary-calendar',
        delegatedUserEmail: 'calendar.user@example.test',
        serviceAccountKeyFilePath: '/tmp/service-account.json',
      },
      () => ({
        events: {
          list: async (_request, options) => {
            requestOptions.push(options);
            return { data: {} };
          },
        },
      }),
      () => undefined,
    );
    await source.listUpcomingEvents({
      nowIso: '2026-12-28T00:00:00Z',
      lookAheadDays: 2,
    });
    expect(requestOptions).toEqual([{ timeout: 60000 }]);
  });
});
