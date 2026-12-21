import type { calendar_v3 } from 'googleapis';
import type { OwnerCalendarRepository } from '../../domain/usecases/adapter-interfaces/OwnerCalendarRepository';
import type { OwnerCalendarEvent } from '../../domain/services/inboundMessage/inboundCalendarInvitationConflict';

type ListEvents = (input: {
  calendarId: string;
  timeMin: string;
  timeMax: string;
  singleEvents: true;
  orderBy: 'startTime';
  timeZone: 'UTC';
  pageToken?: string;
}) => Promise<calendar_v3.Schema$Events>;

export class GoogleCalendarOwnerCalendarRepository implements OwnerCalendarRepository {
  private readonly calendarId: string;
  private readonly listEvents: ListEvents;

  constructor(input: { calendarId: string; listEvents: ListEvents }) {
    this.calendarId = input.calendarId;
    this.listEvents = input.listEvents;
  }

  async listEventsBetween(input: {
    startIso: string;
    endIso: string;
  }): Promise<OwnerCalendarEvent[]> {
    const events: OwnerCalendarEvent[] = [];
    let pageToken: string | undefined;
    do {
      const response = await this.listEvents({
        calendarId: this.calendarId,
        timeMin: input.startIso,
        timeMax: input.endIso,
        singleEvents: true,
        orderBy: 'startTime',
        timeZone: 'UTC',
        ...(pageToken === undefined ? {} : { pageToken }),
      });
      for (const event of response.items ?? []) {
        const startIso =
          event.start?.dateTime ??
          (event.start?.date === undefined
            ? undefined
            : new Date(`${event.start.date}T00:00:00+09:00`).toISOString());
        const endIso =
          event.end?.dateTime ??
          (event.end?.date === undefined
            ? undefined
            : new Date(`${event.end.date}T00:00:00+09:00`).toISOString());
        if (startIso === undefined || endIso === undefined) continue;
        events.push({
          title: event.summary ?? '',
          startIso,
          endIso,
        });
      }
      pageToken = response.nextPageToken ?? undefined;
    } while (pageToken !== undefined);
    return events;
  }
}
