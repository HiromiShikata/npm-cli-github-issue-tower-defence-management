import { isTdpmNotificationCommentBody } from '../../../domain/usecases/isTdpmNotificationCommentBody';
import {
  isConsoleElapsedTimeCommentBody,
  stripConsoleElapsedTimeLine,
} from './consoleElapsedTimeComment';

export type ExecutiveSummaryComment = { body: string };

const EXECUTIVE_SUMMARY_HEADING =
  /##\s+(?:エグゼクティブサマリ(?:\s*\/\s*Executive\s+Summary)?|Executive\s+Summary)\s*\n/i;
const FROM_LINE = /^From:\s+:robot:/m;
const NEXT_SECTION_HEADING = /^##\s/m;
const SUMMARY_KIND_LINE = /^(?:種別|Kind):/;
const OWNER_ANSWER_HEADING = /^##\s+オーナーの質問への回答\s*$/;

const isBlankLine = (line: string): boolean => line.trim() === '';

const summaryListBlockFrom = (lines: string[], startIndex: number): string => {
  let endIndex = startIndex + 1;
  for (let index = startIndex + 1; index < lines.length; index++) {
    const line = lines[index];
    if (isBlankLine(line)) continue;
    if (line.startsWith('- ') || /^\s/.test(line)) {
      endIndex = index + 1;
      continue;
    }
    break;
  }
  return lines.slice(startIndex, endIndex).join('\n');
};

const firstNonBlankLineIndex = (lines: string[], fromIndex: number): number => {
  for (let index = fromIndex; index < lines.length; index++) {
    if (!isBlankLine(lines[index])) return index;
  }
  return -1;
};

const isFenceDelimiter = (line: string): boolean =>
  line.trimStart().startsWith('```');

const ownerAnswerText = (
  lines: string[],
  fromIndex: number,
  endIndex: number,
): string | null => {
  let headingIndex = -1;
  for (let index = fromIndex + 1; index < endIndex; index++) {
    if (OWNER_ANSWER_HEADING.test(lines[index])) {
      headingIndex = index;
      break;
    }
  }
  if (headingIndex === -1) return null;
  let answerEndIndex = endIndex;
  let inFence = false;
  for (let index = headingIndex + 1; index < endIndex; index++) {
    const line = lines[index];
    if (isFenceDelimiter(line)) {
      inFence = !inFence;
      continue;
    }
    if (
      !inFence &&
      (NEXT_SECTION_HEADING.test(line) || SUMMARY_KIND_LINE.test(line))
    ) {
      answerEndIndex = index;
      break;
    }
  }
  const text = lines.slice(headingIndex, answerEndIndex).join('\n').trim();
  return text.length > 0 ? text : null;
};

const joinAnswerAndSummary = (
  answer: string | null,
  summary: string | null,
): string | null => {
  if (answer === null) return summary;
  if (summary === null) return answer;
  return `${answer}\n\n${summary}`;
};

const findTopLevelKindIndex = (lines: string[], fromIndex: number): number => {
  let inFence = false;
  for (let index = fromIndex + 1; index < lines.length; index++) {
    const line = lines[index];
    if (isFenceDelimiter(line)) {
      inFence = !inFence;
      continue;
    }
    if (!inFence && SUMMARY_KIND_LINE.test(line)) return index;
  }
  return -1;
};

const extractHeadinglessExecutiveSummary = (body: string): string | null => {
  const lines = body.split(/\r?\n/);
  const fromIndex = firstNonBlankLineIndex(lines, 0);
  if (fromIndex === -1 || !FROM_LINE.test(lines[fromIndex])) {
    return null;
  }
  const kindIndex = findTopLevelKindIndex(lines, fromIndex);
  if (kindIndex === -1) {
    return null;
  }
  const answer = ownerAnswerText(lines, fromIndex, kindIndex);
  if (answer === null) {
    const firstContentIndex = firstNonBlankLineIndex(lines, fromIndex + 1);
    if (
      firstContentIndex !== kindIndex &&
      !NEXT_SECTION_HEADING.test(lines[firstContentIndex])
    ) {
      return null;
    }
  }
  return joinAnswerAndSummary(answer, summaryListBlockFrom(lines, kindIndex));
};

const extractHeadingExecutiveSummary = (
  body: string,
  headingLength: number,
  headingIndex: number,
): string | null => {
  const afterHeading = body.slice(headingIndex + headingLength);
  const fromMatch = FROM_LINE.exec(afterHeading);
  const nextHeadingMatch = NEXT_SECTION_HEADING.exec(afterHeading);

  let endIndex = afterHeading.length;
  if (fromMatch !== null) endIndex = Math.min(endIndex, fromMatch.index);
  if (nextHeadingMatch !== null)
    endIndex = Math.min(endIndex, nextHeadingMatch.index);

  const section = afterHeading.slice(0, endIndex);
  const sectionLines = section.split(/\r?\n/);
  const firstIndex = firstNonBlankLineIndex(sectionLines, 0);
  if (firstIndex !== -1 && SUMMARY_KIND_LINE.test(sectionLines[firstIndex])) {
    return summaryListBlockFrom(sectionLines, firstIndex);
  }

  const trimmed = section.trim();
  return trimmed.length > 0 ? trimmed : null;
};

export const extractExecutiveSummary = (body: string): string | null => {
  const headingMatch = EXECUTIVE_SUMMARY_HEADING.exec(body);
  if (headingMatch === null) {
    return extractHeadinglessExecutiveSummary(body);
  }
  const prefixLines = body.slice(0, headingMatch.index).split(/\r?\n/);
  const prefixFromIndex = firstNonBlankLineIndex(prefixLines, 0);
  const answer =
    prefixFromIndex !== -1 && FROM_LINE.test(prefixLines[prefixFromIndex])
      ? ownerAnswerText(prefixLines, prefixFromIndex, prefixLines.length)
      : null;
  return joinAnswerAndSummary(
    answer,
    extractHeadingExecutiveSummary(
      body,
      headingMatch[0].length,
      headingMatch.index,
    ),
  );
};

const isEmptyElapsedTimeCommentBody = (body: string): boolean =>
  (isConsoleElapsedTimeCommentBody(body) &&
    stripConsoleElapsedTimeLine(body).trim() === '') ||
  /^\[Elapsed time\].*$/.test(body.trim());

export const extractLastCommentDisplayText = <
  Comment extends ExecutiveSummaryComment,
>(
  comments: Comment[],
): string | null => {
  const nonElapsed = comments.filter(
    (comment) => !isEmptyElapsedTimeCommentBody(comment.body),
  );
  if (nonElapsed.length === 0) {
    return null;
  }
  const nonNotification = nonElapsed.filter(
    (comment) => !isTdpmNotificationCommentBody(comment.body),
  );
  const target =
    nonNotification.length > 0
      ? nonNotification[nonNotification.length - 1]
      : nonElapsed[nonElapsed.length - 1];
  const body = stripConsoleElapsedTimeLine(target.body);
  const summary = extractExecutiveSummary(body);
  if (summary !== null) {
    return summary;
  }
  const trimmed = body.trim();
  return trimmed.length > 0 ? trimmed : null;
};

export const summarizeLastCommentBodies = (
  commentBodies: string[],
): string | null =>
  extractLastCommentDisplayText(commentBodies.map((body) => ({ body })));
