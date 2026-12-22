import type {
  CandidateTask,
  InboundMessage,
} from '../../entities/inboundMessage/InboundMessage';
import { labeledPlatformIdentifiersOf } from './inboundCandidateSearchTerms';

export type ThreadMatchResult =
  | { kind: 'singleThreadMatch'; task: CandidateTask }
  | { kind: 'noSingleThreadMatch' };

const containsTrackerKey = (text: string, trackerKey: string): boolean => {
  const escapedTrackerKey = trackerKey.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(
    `(?<![A-Za-z0-9_-])${escapedTrackerKey}(?![A-Za-z0-9_-])`,
  ).test(text);
};

const TRACKER_KEY_PATTERN = /^[A-Z][A-Z0-9_]*-[0-9]+$/;
const URL_PATTERN = /https?:\/\/[^\s<>"')\]\u0080-\uFFFF]+/g;

const containsTrackerKeyViewUrl = (
  body: string,
  trackerKey: string,
  title: string,
): boolean => {
  let containsTrackerKeyUrl = false;
  let containsDifferentTrackerKeyUrl = false;
  for (const url of body.match(URL_PATTERN) ?? []) {
    const finalPathSegment = url
      .replace(/[.,;:!?。、．，；：！？]+$/, '')
      .replace(/[?#].*$/, '')
      .replace(/\/+$/, '')
      .split('/')
      .at(-1);
    if (!finalPathSegment || !TRACKER_KEY_PATTERN.test(finalPathSegment)) {
      continue;
    }
    if (finalPathSegment === trackerKey) {
      containsTrackerKeyUrl = true;
    } else {
      containsDifferentTrackerKeyUrl = true;
    }
  }
  if (!containsTrackerKeyUrl) return false;
  return (
    !containsDifferentTrackerKeyUrl ||
    containsTrackerKeyNumber(title, trackerKey)
  );
};

const containsTrackerKeyNumber = (
  title: string,
  trackerKey: string,
): boolean => {
  const trackerKeyNumberMatch = /-([0-9]+)$/.exec(trackerKey);
  if (trackerKeyNumberMatch === null) return false;
  const trackerKeyNumber = trackerKeyNumberMatch[1];
  return new RegExp(`(?<![0-9])${trackerKeyNumber}(?![0-9])`).test(title);
};

export const eligibleCandidatesOf = (
  trackerKey: string | null,
  candidates: readonly CandidateTask[],
): CandidateTask[] => {
  if (trackerKey === null) return [...candidates];
  return candidates.filter(
    (candidate) =>
      containsTrackerKey(candidate.title, trackerKey) ||
      (candidate.body !== undefined &&
        containsTrackerKeyViewUrl(candidate.body, trackerKey, candidate.title)),
  );
};

export const findSingleThreadMatchedTask = (
  message: InboundMessage,
  threadMatchedTasks: readonly CandidateTask[],
): ThreadMatchResult =>
  threadMatchedTasks.length === 1 && message.conversationId !== ''
    ? { kind: 'singleThreadMatch', task: threadMatchedTasks[0] }
    : { kind: 'noSingleThreadMatch' };

export const isThreadMatchWithDifferentPlatformIdentifiers = (
  message: InboundMessage,
  task: CandidateTask,
): boolean => {
  const messageIdentifiers = new Set(
    labeledPlatformIdentifiersOf(`${message.subject}\n${message.body}`).filter(
      (identifier) => /[A-Za-z]/.test(identifier),
    ),
  );
  const taskIdentifiers = labeledPlatformIdentifiersOf(
    `${task.title}\n${task.body ?? ''}`,
  ).filter((identifier) => /[A-Za-z]/.test(identifier));
  return (
    messageIdentifiers.size > 0 &&
    taskIdentifiers.length > 0 &&
    !taskIdentifiers.some((identifier) => messageIdentifiers.has(identifier))
  );
};

export const mergeCandidateTasks = (
  ...taskLists: readonly (readonly CandidateTask[])[]
): CandidateTask[] => {
  const byUrl = new Map<string, CandidateTask>();
  for (const taskList of taskLists) {
    for (const task of taskList) {
      byUrl.set(task.issueUrl, task);
    }
  }
  return [...byUrl.values()];
};
