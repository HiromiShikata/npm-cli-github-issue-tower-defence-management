import type {
  ConsoleComment,
  ConsoleCrossReference,
  ConsoleCrossReferenceSource,
} from './types';

export type CrossReferenceAssignment = {
  commentCrossReferences: ConsoleCrossReference[][];
  descriptionCrossReferences: ConsoleCrossReference[];
};

const timeOf = (iso: string): number => Date.parse(iso);

const byReferencedAtAscending = (
  left: ConsoleCrossReference,
  right: ConsoleCrossReference,
): number => timeOf(left.referencedAt) - timeOf(right.referencedAt);

export const assignCrossReferencesToComments = (
  comments: ConsoleComment[],
  crossReferences: ConsoleCrossReference[],
): CrossReferenceAssignment => {
  const commentCrossReferences: ConsoleCrossReference[][] = comments.map(
    () => [],
  );
  const descriptionCrossReferences: ConsoleCrossReference[] = [];
  for (const reference of crossReferences) {
    const referencedAt = timeOf(reference.referencedAt);
    let targetIndex = -1;
    comments.forEach((comment, index) => {
      if (timeOf(comment.createdAt) <= referencedAt) {
        targetIndex = index;
      }
    });
    if (targetIndex === -1) {
      descriptionCrossReferences.push(reference);
    } else {
      commentCrossReferences[targetIndex]?.push(reference);
    }
  }
  for (const references of commentCrossReferences) {
    references.sort(byReferencedAtAscending);
  }
  descriptionCrossReferences.sort(byReferencedAtAscending);
  return { commentCrossReferences, descriptionCrossReferences };
};

const repositoryNameOf = (nameWithOwner: string): string => {
  const slashIndex = nameWithOwner.indexOf('/');
  return slashIndex === -1
    ? nameWithOwner
    : nameWithOwner.slice(slashIndex + 1);
};

export const formatCrossReferenceLabel = (
  source: ConsoleCrossReferenceSource,
  currentNameWithOwner: string,
): string =>
  source.repositoryNameWithOwner === currentNameWithOwner
    ? `#${source.number}`
    : `${repositoryNameOf(source.repositoryNameWithOwner)}#${source.number}`;

export const nameWithOwnerOfIssueUrl = (
  issueUrl: string | undefined,
): string => {
  const match = /github\.com\/([^/]+\/[^/]+)\//.exec(issueUrl ?? '');
  return match?.[1] ?? '';
};
