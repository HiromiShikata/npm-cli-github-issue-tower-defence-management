import type { Comment } from './Comment';
import type { ProjectItemKind } from './ProjectItem';

export type ProjectItemState = 'open' | 'closed' | 'merged';

export type ProjectItemStateReason = 'completed' | 'not_planned';

export type CrossReferenceSource = {
  kind: ProjectItemKind;
  repositoryNameWithOwner: string;
  number: number;
  title: string;
  state: ProjectItemState;
  stateReason: ProjectItemStateReason | null;
  url: string;
};

export type CrossReference = {
  referencedAt: Date;
  source: CrossReferenceSource;
};

export type CrossReferenceAssignment = {
  descriptionCrossReferences: CrossReference[];
  commentCrossReferences: CrossReference[][];
};

export const assignCrossReferencesToComments = (
  comments: Comment[],
  crossReferences: CrossReference[],
): CrossReferenceAssignment => {
  const descriptionCrossReferences: CrossReference[] = [];
  const commentCrossReferences = comments.map(() => [] as CrossReference[]);

  for (const crossReference of crossReferences) {
    let latestCommentIndex = -1;
    for (
      let commentIndex = 0;
      commentIndex < comments.length;
      commentIndex += 1
    ) {
      if (comments[commentIndex].createdAt <= crossReference.referencedAt) {
        latestCommentIndex = commentIndex;
      }
    }

    if (latestCommentIndex === -1) {
      descriptionCrossReferences.push(crossReference);
    } else {
      commentCrossReferences[latestCommentIndex].push(crossReference);
    }
  }

  descriptionCrossReferences.sort(
    (first, second) =>
      first.referencedAt.getTime() - second.referencedAt.getTime(),
  );
  for (const references of commentCrossReferences) {
    references.sort(
      (first, second) =>
        first.referencedAt.getTime() - second.referencedAt.getTime(),
    );
  }

  return { descriptionCrossReferences, commentCrossReferences };
};
