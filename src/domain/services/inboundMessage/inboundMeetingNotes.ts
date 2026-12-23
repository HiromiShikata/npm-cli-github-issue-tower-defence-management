import type { InboundMessage } from '../../entities/inboundMessage/InboundMessage';

export const MEETING_NOTES_SUBJECT_PREFIX = 'Notes:';

const meetingNamePattern = new RegExp(
  `^\\s*${MEETING_NOTES_SUBJECT_PREFIX}\\s*(?:'(.+)'\\s*(?:\\d{1,2}\\s+[A-Za-z]{3}\\s+\\d{4})?|"([^"]+)"|‘([^’]+)’|“([^”]+)”|「([^」]+)」)`,
);

export const isMeetingNotesInboundMessage = (
  message: InboundMessage,
): boolean =>
  message.channel === 'gmail' &&
  message.subject.trimStart().startsWith(MEETING_NOTES_SUBJECT_PREFIX);

export const meetingNameOfInboundMessage = (
  message: InboundMessage,
): string | null => {
  if (!isMeetingNotesInboundMessage(message)) return null;
  const match = meetingNamePattern.exec(message.subject);
  if (match === null) return null;
  return (
    match.slice(1).find((name): name is string => name !== undefined) ?? null
  );
};
