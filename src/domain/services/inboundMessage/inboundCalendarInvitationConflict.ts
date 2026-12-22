export type OwnerCalendarEvent = {
  title: string;
  startIso: string;
  endIso: string;
};

export type InvitationTimeRange = {
  startIso: string;
  endIso: string;
};

const invitationPrefix =
  /^(Invitation: |New invitation: |Updated invitation: |Canceled event: |招待: |招待 - 更新: |予定のキャンセル: |更新された招待: |招待状: |キャンセルされた予定: )/;
const japaneseInvitationTime =
  / - (\d{4})\/(\d{2})\/(\d{2}) \((?:月|火|水|木|金|土|日)\) (\d{1,2}):(\d{2}) ～ (\d{1,2}):(\d{2}) \(JST\)/;
const japaneseInvitationTitle = /^(.*) - (?=\d{4}\/\d{2}\/\d{2} \()/;
const calendarReplyPrefix =
  /^(承諾:|辞退:|仮承諾:|Accepted:|Declined:|Tentatively accepted:)(?: ?)/;
const japaneseCalendarReplyMeetingTitle = /^(.*) - (?=\d{4}\/\d{2}\/\d{2} \()/;
const invitationTime =
  / @ [A-Za-z]{3} (\d{1,2}) ([A-Za-z]{3}) (\d{4}) (\d{1,2})(?::(\d{2}))?(am|pm) - (\d{1,2})(?::(\d{2}))?(am|pm) \(GMT([+-]\d{1,2})(?::(\d{2}))?\)/i;
const months = [
  'jan',
  'feb',
  'mar',
  'apr',
  'may',
  'jun',
  'jul',
  'aug',
  'sep',
  'oct',
  'nov',
  'dec',
];

export const isCalendarInvitationSubject = (subject: string): boolean =>
  invitationPrefix.test(subject);

export const isCalendarReplySubject = (subject: string): boolean =>
  calendarReplyPrefix.test(subject);

export const replyMeetingTitleOf = (subject: string): string => {
  const match = calendarReplyPrefix.exec(subject);
  if (match === null) return subject;
  const replySubject = subject.slice(match[0].length);
  const japaneseTitleMatch =
    japaneseCalendarReplyMeetingTitle.exec(replySubject);
  return (japaneseTitleMatch?.[1] ?? replySubject.split(' @ ', 1)[0]).trim();
};

const standardCalendarReplyLines = [
  /(has|have) (accepted|declined|tentatively accepted) this invitation/i,
  /^Reply for /,
  /^Invitation from Google Calendar/,
  /^You are receiving this/,
  /^View all guest info$/,
  /^Forwarding this invitation/,
  /^To stop receiving/,
  /^Join with Google Meet/,
  /^Learn more/,
  /^When$/,
  /^Who$/,
  /^Organizer$/,
  /^Guests$/,
  /^Calendar$/,
  /^Location$/,
  /^Join by phone$/,
  /^(?:Sun|Mon|Tue|Wed|Thu|Fri|Sat)\b.*\d{1,2}:\d{2}/i,
];
const englishReplyStatusLine =
  /\b(has|have) (accepted|declined|tentatively accepted) this invitation\.?\s*$/i;
const emailAddressLine = /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/i;
const wholeLineUrl = /^https?:\/\/\S+$/i;
const wholeLineEmailAddress = /^[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}$/i;
const japaneseReplyStatusLine = /(承諾|受諾|辞退|仮承諾)しました。\s*$/;
const eventDetailLabels = [
  '場所',
  '会議URL',
  '出席者',
  '招待者',
  '日時',
  '参加者',
  '主催者',
  'Where',
  'When',
  'Who',
  'Organizer',
  'Guests',
  'Joining instructions',
  'Calendar',
  'Location',
  'Join by phone',
];
const labelledEventDetailLine = new RegExp(
  `^(?:${eventDetailLabels.join('|')})[:：]`,
  'i',
);
const calendarReplyDateTimeLine =
  /^\d{4}\/\d{1,2}\/\d{1,2}\s+\((?:月|火|水|木|金|土|日)(?:曜日)?\)(?:\s+⋅)?(?:\s+\d{1,2}:\d{2}\s*(?:～|~|-)\s*\d{1,2}:\d{2}(?:\s+(?:\([A-Za-z]+(?:[+-]\d{1,2})?\)|[A-Za-z]+(?:[+-]\d{1,2})?))?)?$/;
const englishCalendarReplyDateTimeLine =
  /^(?:Sun|Mon|Tue|Wed|Thu|Fri|Sat)\b.*\b\d{1,2}(?::\d{2})?\s*(?:am|pm)\b.*$/i;
const japaneseBookingPageAnswerPrompt = 'ご相談になりたいことをお書きください';
const japaneseBookingPageBookerDetailsPrefix = '予約者:';
const japaneseBookingPageAssigneeMarker = 'の担当の';

export const responderCommentOf = (body: string): string | null => {
  const bodyLines = body.split(/\r?\n/);
  const answerPromptIndex = bodyLines.findIndex((line) =>
    line.includes(japaneseBookingPageAnswerPrompt),
  );
  if (answerPromptIndex >= 0) {
    const answerLines: string[] = [];
    for (const line of bodyLines.slice(answerPromptIndex + 1)) {
      const trimmedLine = line.trim();
      if (
        trimmedLine.includes(japaneseBookingPageAssigneeMarker) ||
        standardCalendarReplyLines.some((pattern) => pattern.test(trimmedLine))
      )
        break;
      if (
        trimmedLine.length > 0 &&
        !trimmedLine.includes('http://') &&
        !trimmedLine.includes('https://')
      )
        answerLines.push(trimmedLine);
    }
    const answer = answerLines.join('\n').trim();
    return answer.length > 0 ? answer : null;
  }
  if (
    bodyLines.some((line) =>
      line.trim().startsWith(japaneseBookingPageBookerDetailsPrefix),
    )
  )
    return null;
  const englishReplyStatusIndex = bodyLines.findIndex((line) =>
    englishReplyStatusLine.test(line.trim()),
  );
  if (
    englishReplyStatusIndex < 0 &&
    bodyLines.some((line) =>
      /^(?:When|Who|Organizer|Guests|Calendar|Location|Join by phone|日時:|参加者:|主催者:|Google Calendar からの通知|(?:Sun|Mon|Tue|Wed|Thu|Fri|Sat)\b.*\d{1,2}:\d{2})/i.test(
        line.trim(),
      ),
    )
  )
    return null;
  const japaneseReplyStatusIndex = bodyLines.findIndex((line) =>
    japaneseReplyStatusLine.test(line.trim()),
  );
  if (japaneseReplyStatusIndex >= 0) {
    const dateTimeIndex = bodyLines.findIndex(
      (line, index) =>
        index > japaneseReplyStatusIndex &&
        calendarReplyDateTimeLine.test(line.trim()),
    );
    if (dateTimeIndex <= japaneseReplyStatusIndex) return null;
    const eventTitleIndex = dateTimeIndex - 1;
    if (eventTitleIndex <= japaneseReplyStatusIndex) return null;
    const commentLines = bodyLines
      .slice(japaneseReplyStatusIndex + 1, eventTitleIndex)
      .filter((line) => {
        const trimmedLine = line.trim();
        return (
          trimmedLine.length > 0 &&
          !wholeLineUrl.test(trimmedLine) &&
          !wholeLineEmailAddress.test(trimmedLine) &&
          !calendarReplyDateTimeLine.test(trimmedLine) &&
          !labelledEventDetailLine.test(trimmedLine) &&
          !standardCalendarReplyLines.some((pattern) =>
            pattern.test(trimmedLine),
          )
        );
      });
    const comment = commentLines.join('\n').trim();
    return comment.length > 0 ? comment : null;
  }
  if (englishReplyStatusIndex < 0) return null;
  const commentSourceLines = bodyLines.slice(englishReplyStatusIndex + 1);
  const commentBlockLines: string[] = [];
  for (const line of commentSourceLines) {
    if (line.trim().length === 0) break;
    commentBlockLines.push(line);
  }
  const commentLines = commentBlockLines.filter((line) => {
    const trimmedLine = line.trim();
    return (
      trimmedLine.length > 0 &&
      !trimmedLine.includes('http://') &&
      !trimmedLine.includes('https://') &&
      !emailAddressLine.test(trimmedLine) &&
      !japaneseReplyStatusLine.test(trimmedLine) &&
      !labelledEventDetailLine.test(trimmedLine) &&
      !standardCalendarReplyLines.some((pattern) => pattern.test(trimmedLine))
    );
  });
  const comment = commentLines.join('\n').trim();
  return comment.length > 0 ? comment : null;
};

export const englishReplyNeedsReview = (body: string): boolean => {
  const bodyLines = body.split(/\r?\n/);
  const englishReplyStatusIndex = bodyLines.findIndex((line) =>
    englishReplyStatusLine.test(line.trim()),
  );
  if (englishReplyStatusIndex < 0) return false;
  if (responderCommentOf(body) !== null) return false;
  const blankLineIndex = bodyLines.findIndex(
    (line, index) =>
      index > englishReplyStatusIndex && line.trim().length === 0,
  );
  if (blankLineIndex < 0) return false;
  return bodyLines.slice(blankLineIndex + 1).some((line) => {
    const trimmedLine = line.trim();
    return (
      trimmedLine.length > 0 &&
      !wholeLineUrl.test(trimmedLine) &&
      !wholeLineEmailAddress.test(trimmedLine) &&
      !labelledEventDetailLine.test(trimmedLine) &&
      !englishCalendarReplyDateTimeLine.test(trimmedLine) &&
      !standardCalendarReplyLines.some((pattern) => pattern.test(trimmedLine))
    );
  });
};

export const invitationTitleOf = (subject: string): string => {
  const match = invitationPrefix.exec(subject);
  if (match === null) return subject;
  const invitationBody = subject.slice(match[0].length);
  const japaneseTitleMatch = japaneseInvitationTitle.exec(invitationBody);
  if (japaneseTitleMatch !== null) return japaneseTitleMatch[1].trim();
  return invitationBody.split(' @ ', 1)[0].trim();
};

const utcIsoOf = (
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  meridiem: string,
  offsetSign: 1 | -1,
  offsetHours: number,
  offsetMinutes: number,
): string | null => {
  if (
    month < 0 ||
    day < 1 ||
    hour < 1 ||
    hour > 12 ||
    minute < 0 ||
    minute > 59 ||
    offsetHours < 0 ||
    offsetHours > 23 ||
    offsetMinutes < 0 ||
    offsetMinutes > 59
  )
    return null;
  const utcHour = (hour % 12) + (meridiem.toLowerCase() === 'pm' ? 12 : 0);
  const baseDate = new Date(Date.UTC(year, month, day, utcHour, minute));
  if (
    baseDate.getUTCFullYear() !== year ||
    baseDate.getUTCMonth() !== month ||
    baseDate.getUTCDate() !== day ||
    baseDate.getUTCHours() !== utcHour ||
    baseDate.getUTCMinutes() !== minute
  )
    return null;
  const offsetTotalMinutes = offsetSign * (offsetHours * 60 + offsetMinutes);
  const timestamp = baseDate.getTime() - offsetTotalMinutes * 60_000;
  const date = new Date(timestamp);
  return date.toISOString();
};

const japaneseInvitationTimeRangeOf = (
  subject: string,
): InvitationTimeRange | null => {
  const match = japaneseInvitationTime.exec(subject);
  if (match === null) return null;
  const [
    ,
    yearText,
    monthText,
    dayText,
    startText,
    startMinuteText,
    endText,
    endMinuteText,
  ] = match;
  const year = Number(yearText);
  const month = Number(monthText) - 1;
  const day = Number(dayText);
  const toIso = (hourText: string, minuteText: string): string | null => {
    const hour = Number(hourText);
    const minute = Number(minuteText);
    if (hour > 23 || minute > 59) return null;
    const base = new Date(Date.UTC(year, month, day, hour, minute));
    if (
      base.getUTCFullYear() !== year ||
      base.getUTCMonth() !== month ||
      base.getUTCDate() !== day
    )
      return null;
    return new Date(base.getTime() - 9 * 60 * 60_000).toISOString();
  };
  const startIso = toIso(startText, startMinuteText);
  const endIso = toIso(endText, endMinuteText);
  if (startIso === null || endIso === null || startIso >= endIso) return null;
  return { startIso, endIso };
};

export const invitationTimeRangeOf = (
  subject: string,
): InvitationTimeRange | null => {
  const match = invitationTime.exec(subject);
  if (match === null) return japaneseInvitationTimeRangeOf(subject);
  const [
    ,
    dayText,
    monthText,
    yearText,
    startHourText,
    startMinuteText,
    startMeridiem,
    endHourText,
    endMinuteText,
    endMeridiem,
    offsetHourText,
    offsetMinuteText,
  ] = match;
  const month = months.indexOf(monthText.toLowerCase());
  const year = Number(yearText);
  const day = Number(dayText);
  const offsetSign: 1 | -1 = offsetHourText.startsWith('-') ? -1 : 1;
  const offsetHours = Math.abs(Number(offsetHourText));
  const offsetMinutes = Number(offsetMinuteText ?? 0);
  const startIso = utcIsoOf(
    year,
    month,
    day,
    Number(startHourText),
    Number(startMinuteText ?? 0),
    startMeridiem,
    offsetSign,
    offsetHours,
    offsetMinutes,
  );
  const endIso = utcIsoOf(
    year,
    month,
    day,
    Number(endHourText),
    Number(endMinuteText ?? 0),
    endMeridiem,
    offsetSign,
    offsetHours,
    offsetMinutes,
  );
  if (startIso === null || endIso === null || startIso >= endIso) return null;
  return { startIso, endIso };
};

export const overlappingEventsOf = (input: {
  invitationTitle: string;
  invitationRange: InvitationTimeRange;
  events: OwnerCalendarEvent[];
}): OwnerCalendarEvent[] =>
  input.events.filter((event) => {
    // The owner's calendar mirror of the same meeting overlaps its own invitation.
    const mirrorTitle = event.title
      .replace(/^\[HOLD\] /, '')
      .replace(/^[^\s]+@[^\s]+ /, '');
    return (
      mirrorTitle !== input.invitationTitle &&
      Date.parse(event.startIso) < Date.parse(input.invitationRange.endIso) &&
      Date.parse(event.endIso) > Date.parse(input.invitationRange.startIso)
    );
  });
