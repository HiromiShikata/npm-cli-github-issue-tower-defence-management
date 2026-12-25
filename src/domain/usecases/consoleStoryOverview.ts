import type { Issue } from '../entities/Issue';
import { encodeForURI } from './utils';

export const countOpenItemsByStoryOptionId = (
  issues: Issue[],
): Map<string, number> => {
  const openItemCountByStoryOptionId = new Map<string, number>();
  for (const issue of issues) {
    if (issue.storyOptionId != null && !issue.isClosed) {
      openItemCountByStoryOptionId.set(
        issue.storyOptionId,
        (openItemCountByStoryOptionId.get(issue.storyOptionId) ?? 0) + 1,
      );
    }
  }
  return openItemCountByStoryOptionId;
};

export const storyViewUrlOf = (
  urlOfStoryView: string | null,
  storyName: string,
): string | null =>
  urlOfStoryView
    ? `${urlOfStoryView}?sliceBy%5Bvalue%5D=${encodeForURI(storyName)}`
    : null;

export const defaultTaskNameWithOwnerOf = (
  configured: string | null,
  issues: Issue[],
): string | null =>
  configured ??
  issues.find((issue) => issue.nameWithOwner !== '')?.nameWithOwner ??
  null;
