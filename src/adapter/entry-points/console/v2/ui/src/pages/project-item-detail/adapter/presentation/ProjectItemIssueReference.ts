export type IssueReferenceUrl = {
  nameWithOwner: string;
  number: number;
};

export type ReferenceTextSegment =
  | { kind: 'text'; text: string }
  | {
      kind: 'reference';
      label: string;
      nameWithOwner: string;
      number: number;
    };

export type ReferenceTitleSource = {
  repositoryNameWithOwner?: string;
  number: number;
  title: string;
};

const GITHUB_ISSUE_OR_PULL_URL =
  /^https:\/\/github\.com\/([^/\s]+)\/([^/\s]+)\/(?:issues|pull)\/(\d+)(?:[#?].*)?$/;

// `#12` in the item's own repository, or `owner/repo#12` anywhere. A reference
// glued to a preceding word, path or `@` is not a reference.
const ISSUE_NUMBER_REFERENCE_PATTERN =
  /(?<![\w/:@-])(?:([\w.-]+)\/([\w.-]+))?#(\d+)\b/g;

export const parseIssueReferenceUrl = (
  href: string,
): IssueReferenceUrl | null => {
  const match = GITHUB_ISSUE_OR_PULL_URL.exec(href.trim());
  if (match === null) {
    return null;
  }
  const [, owner, repo, numberText] = match;
  return {
    nameWithOwner: `${owner}/${repo}`,
    number: Number.parseInt(numberText, 10),
  };
};

export const referenceTitleKey = (
  nameWithOwner: string,
  number: number,
): string => `${nameWithOwner.toLowerCase()}#${number}`;

export const buildReferenceTitles = (
  items: readonly ReferenceTitleSource[],
): ReadonlyMap<string, string> => {
  const titles = new Map<string, string>();
  for (const item of items) {
    if (
      item.repositoryNameWithOwner === undefined ||
      item.title.trim() === ''
    ) {
      continue;
    }
    titles.set(
      referenceTitleKey(item.repositoryNameWithOwner, item.number),
      item.title,
    );
  }
  return titles;
};

export const splitIssueReferences = (
  text: string,
  repositoryNameWithOwner: string | null,
): ReferenceTextSegment[] => {
  const segments: ReferenceTextSegment[] = [];
  let plainStart = 0;
  for (const match of text.matchAll(ISSUE_NUMBER_REFERENCE_PATTERN)) {
    const start = match.index ?? 0;
    const [label, owner, repo, numberText] = match;
    const nameWithOwner =
      owner === undefined ? repositoryNameWithOwner : `${owner}/${repo}`;
    if (nameWithOwner === null) {
      continue;
    }
    if (start > plainStart) {
      segments.push({ kind: 'text', text: text.slice(plainStart, start) });
    }
    segments.push({
      kind: 'reference',
      label,
      nameWithOwner,
      number: Number.parseInt(numberText, 10),
    });
    plainStart = start + label.length;
  }
  if (plainStart < text.length) {
    segments.push({ kind: 'text', text: text.slice(plainStart) });
  }
  return segments;
};

export type ProjectItemMarkdownReferences = {
  repositoryNameWithOwner: string | null;
  titles: ReadonlyMap<string, string>;
  itemUrl: string | null;
};

export const noProjectItemMarkdownReferences: ProjectItemMarkdownReferences = {
  repositoryNameWithOwner: null,
  titles: new Map(),
  itemUrl: null,
};
