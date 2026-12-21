import type { OwnerCalendarEvent } from '../../services/inboundMessage/inboundCalendarInvitationConflict';

export interface OwnerCalendarRepository {
  listEventsBetween(input: {
    startIso: string;
    endIso: string;
  }): Promise<OwnerCalendarEvent[]>;
}
