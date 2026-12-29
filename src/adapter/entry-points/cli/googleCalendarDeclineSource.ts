import { google, type calendar_v3 } from 'googleapis';
import type { CalendarEventInput } from '../../../domain/services/inboundMessage/inboundCalendarDecline';

export type GoogleCalendarDeclineSourceConfig = {
  calendarId: string;
  delegatedUserEmail: string;
  serviceAccountKeyFilePath: string;
};
type JwtOptions = { keyFile: string; subject: string; scopes: string[] };
const CALENDAR_LIST_TIMEOUT_MILLISECONDS = 60 * 1000;
type CalendarClient = {
  events: {
    list: (
      request: calendar_v3.Params$Resource$Events$List,
      options: { timeout: number },
    ) => Promise<{ data: calendar_v3.Schema$Events }>;
  };
};
export type CalendarClientFactory = (options: {
  auth: Parameters<typeof google.calendar>[0]['auth'];
}) => CalendarClient;

export class GoogleCalendarDeclineSource {
  private readonly client: CalendarClient;
  constructor(
    private readonly config: GoogleCalendarDeclineSourceConfig,
    clientFactory: CalendarClientFactory = ({ auth }) =>
      google.calendar({
        version: 'v3',
        auth,
      }),
    jwtConstructor: (
      options: JwtOptions,
    ) => Parameters<typeof google.calendar>[0]['auth'] = (options) =>
      new google.auth.JWT(options),
  ) {
    this.client = clientFactory({
      auth: jwtConstructor({
        keyFile: config.serviceAccountKeyFilePath,
        subject: config.delegatedUserEmail,
        scopes: ['https://www.googleapis.com/auth/calendar.events'],
      }),
    });
  }

  async listUpcomingEvents(input: {
    nowIso: string;
    lookAheadDays: number;
  }): Promise<CalendarEventInput[]> {
    const events: CalendarEventInput[] = [];
    let pageToken: string | undefined;
    const timeMax = new Date(
      Date.parse(input.nowIso) + input.lookAheadDays * 24 * 60 * 60 * 1000,
    ).toISOString();
    do {
      const response = await this.client.events.list(
        {
          calendarId: this.config.calendarId,
          singleEvents: true,
          orderBy: 'startTime',
          showDeleted: false,
          timeMin: input.nowIso,
          timeMax,
          pageToken,
        },
        { timeout: CALENDAR_LIST_TIMEOUT_MILLISECONDS },
      );
      events.push(...(response.data.items ?? []).map(calendarEventToInput));
      pageToken = response.data.nextPageToken ?? undefined;
    } while (pageToken !== undefined);
    return events;
  }
}

export const calendarEventToInput = (
  event: calendar_v3.Schema$Event,
): CalendarEventInput => ({
  id: event.id ?? '',
  summary: event.summary ?? null,
  status: event.status ?? null,
  startDateTimeIso: event.start?.dateTime ?? null,
  attendees: (event.attendees ?? [])
    .filter(
      (attendee): attendee is typeof attendee & { email: string } =>
        typeof attendee.email === 'string',
    )
    .map((attendee) => ({
      email: attendee.email,
      displayName: attendee.displayName ?? null,
      responseStatus: attendee.responseStatus ?? null,
      comment: attendee.comment ?? null,
      self: attendee.self ?? false,
      organizer: attendee.organizer ?? false,
    })),
});
