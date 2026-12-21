import { GoogleCalendarOwnerCalendarRepository } from './GoogleCalendarOwnerCalendarRepository';

describe('GoogleCalendarOwnerCalendarRepository', () => {
  it('maps all-day items from the owner calendar timezone', async () => {
    const listEvents = jest.fn(async () => ({
      items: [
        {
          summary: 'Owner holiday',
          start: { date: '2026-12-17' },
          end: { date: '2026-12-18' },
        },
        {
          summary: 'Missing time and date',
          start: {},
          end: {},
        },
      ],
    }));
    const repository = new GoogleCalendarOwnerCalendarRepository({
      calendarId: 'owner-calendar',
      listEvents,
    });

    await expect(
      repository.listEventsBetween({
        startIso: '2026-12-16T15:00:00.000Z',
        endIso: '2026-12-18T15:00:00.000Z',
      }),
    ).resolves.toEqual([
      {
        title: 'Owner holiday',
        startIso: '2026-12-16T15:00:00.000Z',
        endIso: '2026-12-17T15:00:00.000Z',
      },
    ]);
  });

  it('lists calendar events across all pages and maps event fields', async () => {
    const listEvents = jest
      .fn()
      .mockResolvedValueOnce({
        items: [
          {
            summary: 'Team review',
            start: { dateTime: '2026-12-17T02:00:00Z' },
            end: { dateTime: '2026-12-17T02:30:00Z' },
          },
          {
            summary: 'All day event',
            start: { date: '2026-12-17' },
            end: { date: '2026-12-18' },
          },
        ],
        nextPageToken: 'next-page',
      })
      .mockResolvedValueOnce({
        items: [
          {
            start: { dateTime: '2026-12-17T03:00:00Z' },
            end: { dateTime: '2026-12-17T03:30:00Z' },
          },
        ],
      });
    const repository = new GoogleCalendarOwnerCalendarRepository({
      calendarId: 'owner-calendar',
      listEvents,
    });

    await expect(
      repository.listEventsBetween({
        startIso: '2026-12-17T02:00:00Z',
        endIso: '2026-12-17T04:00:00Z',
      }),
    ).resolves.toEqual([
      {
        title: 'Team review',
        startIso: '2026-12-17T02:00:00Z',
        endIso: '2026-12-17T02:30:00Z',
      },
      {
        title: 'All day event',
        startIso: '2026-12-16T15:00:00.000Z',
        endIso: '2026-12-17T15:00:00.000Z',
      },
      {
        title: '',
        startIso: '2026-12-17T03:00:00Z',
        endIso: '2026-12-17T03:30:00Z',
      },
    ]);
    expect(listEvents).toHaveBeenNthCalledWith(1, {
      calendarId: 'owner-calendar',
      timeMin: '2026-12-17T02:00:00Z',
      timeMax: '2026-12-17T04:00:00Z',
      singleEvents: true,
      orderBy: 'startTime',
      timeZone: 'UTC',
    });
    expect(listEvents).toHaveBeenNthCalledWith(2, {
      calendarId: 'owner-calendar',
      timeMin: '2026-12-17T02:00:00Z',
      timeMax: '2026-12-17T04:00:00Z',
      singleEvents: true,
      orderBy: 'startTime',
      timeZone: 'UTC',
      pageToken: 'next-page',
    });
  });
});
