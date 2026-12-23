import type {
  CandidateTask,
  InboundMessage,
} from '../../entities/inboundMessage/InboundMessage';

const MONTH_NUMBER_BY_NAME: Readonly<Record<string, string>> = {
  Jan: '01',
  Feb: '02',
  Mar: '03',
  Apr: '04',
  May: '05',
  Jun: '06',
  Jul: '07',
  Aug: '08',
  Sep: '09',
  Oct: '10',
  Nov: '11',
  Dec: '12',
};

export const occurrenceDateInSubjectOf = (subject: string): string | null => {
  const match = /\b(\d{1,2}) ([A-Za-z]{3}) (\d{4})\b/.exec(subject);
  if (match === null) return null;
  const monthNumber = MONTH_NUMBER_BY_NAME[match[2]];
  if (monthNumber === undefined) return null;
  return `${match[3]}-${monthNumber}-${match[1].padStart(2, '0')}`;
};

const occurrenceDateInTitleOf = (title: string): string | null =>
  /\b(\d{4}-\d{2}-\d{2})\b/.exec(title)?.[1] ?? null;

export const isCandidateForInboundOccurrenceDate = (
  message: InboundMessage,
  candidate: CandidateTask,
): boolean => {
  const messageDate = occurrenceDateInSubjectOf(message.subject);
  const candidateDate = occurrenceDateInTitleOf(candidate.title);
  return (
    messageDate === null ||
    (candidateDate === null
      ? !message.subject.startsWith('Notes:')
      : messageDate === candidateDate)
  );
};

export const isConversationCandidateForInboundOccurrenceDate = (
  message: InboundMessage,
  candidate: CandidateTask,
): boolean => {
  const messageDate = occurrenceDateInSubjectOf(message.subject);
  const candidateDate = occurrenceDateInTitleOf(candidate.title);
  return (
    messageDate === null ||
    candidateDate === null ||
    messageDate === candidateDate
  );
};
