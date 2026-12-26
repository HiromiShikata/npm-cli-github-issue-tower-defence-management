import type { Comment } from './Comment';
import type { ConsoleCommentFoldSettings } from './ConsoleDeviceSettings';

export type CommentFold = {
  isFolded: boolean;
  oldestComments: Comment[];
  foldedComments: Comment[];
  latestComments: Comment[];
};

export const foldComments = (
  comments: Comment[],
  foldSettings: ConsoleCommentFoldSettings,
): CommentFold => {
  const isFolded =
    comments.length > foldSettings.oldestCount + foldSettings.latestCount;

  if (!isFolded) {
    return {
      isFolded: false,
      oldestComments: [...comments],
      foldedComments: [],
      latestComments: [],
    };
  }

  return {
    isFolded: true,
    oldestComments: comments.slice(0, foldSettings.oldestCount),
    foldedComments: comments.slice(
      foldSettings.oldestCount,
      comments.length - foldSettings.latestCount,
    ),
    latestComments:
      foldSettings.latestCount === 0
        ? []
        : comments.slice(-foldSettings.latestCount),
  };
};
