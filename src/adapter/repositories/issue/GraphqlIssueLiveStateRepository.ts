import { postGithubGraphqlJson } from '../githubGraphqlClient';
import type { InTmuxByHumanLiveIssueState } from '../../../domain/usecases/intmux/InTmuxByHumanDataRemoveStaleUseCase';

type IssueReference = {
  url: string;
  owner: string;
  repo: string;
  number: number;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

const issueReferenceOf = (url: string): IssueReference => {
  const match = url.match(
    /^https:\/\/github\.com\/([A-Za-z0-9._-]+)\/([A-Za-z0-9._-]+)\/issues\/(\d+)$/,
  );
  if (!match) {
    throw new Error(`Invalid GitHub issue URL: ${url}`);
  }
  return { url, owner: match[1], repo: match[2], number: Number(match[3]) };
};

const queryOf = (references: IssueReference[]): string => `query {
${references
  .map(
    (
      { owner, repo, number },
      index,
    ) => `  i${index}: repository(owner: "${owner}", name: "${repo}") {
    issue(number: ${number}) {
      url
      state
      projectItems(first: 100) {
        nodes {
          project { id }
          fieldValueByName(name: "Status") {
            ... on ProjectV2ItemFieldSingleSelectValue { name }
          }
        }
      }
    }
  }`,
  )
  .join('\n')}
}`;

const notFoundError = (message: string): boolean =>
  /not found|could not resolve|does not exist|resource not found/i.test(
    message,
  );

const errorMessageOf = (error: unknown): string => {
  if (isRecord(error) && typeof error.message === 'string') {
    return error.message;
  }
  return String(error);
};

const projectIdOf = (node: unknown): string | null => {
  if (!isRecord(node) || !isRecord(node.project)) return null;
  return typeof node.project.id === 'string' ? node.project.id : null;
};

const statusNameOf = (node: unknown): string | null => {
  if (!isRecord(node) || !isRecord(node.fieldValueByName)) return null;
  return typeof node.fieldValueByName.name === 'string'
    ? node.fieldValueByName.name
    : null;
};

export const fetchInTmuxByHumanLiveIssueStates = async (input: {
  ghToken: string;
  issueUrls: readonly string[];
  projectId: string;
  postGraphql?: (input: { ghToken: string; query: string }) => Promise<unknown>;
}): Promise<Map<string, InTmuxByHumanLiveIssueState>> => {
  const references = input.issueUrls.map(issueReferenceOf);
  const postGraphql =
    input.postGraphql ??
    ((request: { ghToken: string; query: string }) =>
      postGithubGraphqlJson<unknown>(request));
  const result = new Map<string, InTmuxByHumanLiveIssueState>();
  for (let start = 0; start < references.length; start += 25) {
    const batch = references.slice(start, start + 25);
    const response = await postGraphql({
      ghToken: input.ghToken,
      query: queryOf(batch),
    });
    if (typeof response !== 'object' || response === null) {
      throw new Error('Invalid GitHub GraphQL response');
    }
    if ('errors' in response && Array.isArray(response.errors)) {
      const messages = response.errors.map(errorMessageOf);
      const nonNotFound = messages.filter((message) => !notFoundError(message));
      if (nonNotFound.length > 0) {
        throw new Error(nonNotFound.join('; '));
      }
    }
    const responseRecord = isRecord(response) ? response : {};
    const data = isRecord(responseRecord.data)
      ? responseRecord.data
      : responseRecord;
    for (const [index, reference] of batch.entries()) {
      const alias = `i${index}`;
      const repository = isRecord(data[alias]) ? data[alias] : null;
      const issue = isRecord(repository?.issue) ? repository.issue : null;
      if (issue === null) {
        result.set(reference.url, {
          url: reference.url,
          isClosed: true,
          statusName: null,
        });
        continue;
      }
      const projectItemsValue = isRecord(issue.projectItems)
        ? issue.projectItems.nodes
        : null;
      const projectItems: unknown[] = Array.isArray(projectItemsValue)
        ? projectItemsValue
        : [];
      const target = projectItems.find(
        (node: unknown) => projectIdOf(node) === input.projectId,
      );
      result.set(reference.url, {
        url: reference.url,
        isClosed: issue.state === 'CLOSED',
        statusName: statusNameOf(target),
      });
    }
  }
  return result;
};
