import type { ConsoleTabName } from '../logic/types';

export type ItemDetailResourceSubject = {
  isPr: boolean;
  relatedOpenPullRequestCount: number;
  tab: ConsoleTabName | null;
};

export const itemDetailLoadsRelatedPullRequests = (
  subject: ItemDetailResourceSubject,
): boolean =>
  !subject.isPr &&
  (subject.relatedOpenPullRequestCount > 0 || subject.tab === 'prs');
