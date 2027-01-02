import { z } from 'zod';
import type { ServerProjectItemDetailGateway } from '../../usecase/adapter-interface/serverProjectItemDetailGateway';

const date = z.string().datetime({ offset: true });
const mergeStatus = z.object({
  isConflicted: z.boolean(),
  mergeableStatus: z.enum(['MERGEABLE', 'CONFLICTING', 'UNKNOWN']),
  isPassedAllCiJob: z.boolean(),
  isCiStateSuccess: z.boolean(),
  isBranchOutOfDate: z.boolean(),
  missingRequiredCheckNames: z.array(z.string()),
});
const changedFile = z.object({
  path: z.string(),
  additions: z.number().int(),
  deletions: z.number().int(),
  status: z.string(),
  patch: z.string().nullable(),
  rawUrl: z.string().nullable(),
});
const commit = z.object({
  sha: z.string(),
  message: z.string(),
  author: z.string(),
  authoredAt: date,
});
const pullRequest = z.object({
  mergeStatus: mergeStatus.nullable(),
  files: z.array(changedFile),
  commits: z.array(commit),
});
const relatedPullRequest = z.object({
  url: z.string(),
  branchName: z.string().nullable(),
  createdAt: date,
  isDraft: z.boolean(),
  isResolvedAllReviewComments: z.boolean(),
  isCiStatusAvailable: z.boolean(),
  mergeStatus,
  summary: z
    .object({
      title: z.string(),
      body: z.string(),
      additions: z.number().int(),
      deletions: z.number().int(),
      changedFiles: z.number().int(),
    })
    .nullable(),
  files: z.array(changedFile),
  commits: z.array(commit),
});
const source = z.object({
  kind: z.enum(['Issue', 'PullRequest']),
  repositoryNameWithOwner: z.string(),
  number: z.number().int(),
  title: z.string(),
  state: z.enum(['open', 'closed', 'merged']),
  stateReason: z.enum(['completed', 'not_planned']).nullable(),
  url: z.string(),
});
const responseSchema = z.object({
  issueOperationsEnabled: z.boolean().optional(),
  projectItemId: z.string().min(1),
  url: z.string(),
  title: z.string(),
  body: z.string(),
  labels: z.array(z.string()),
  state: z.enum(['open', 'closed', 'merged']),
  stateReason: z.enum(['completed', 'not_planned']).nullable(),
  comments: z.array(
    z.object({
      commentId: z.string().min(1),
      author: z.string(),
      body: z.string(),
      createdAt: date,
    }),
  ),
  crossReferences: z.array(z.object({ referencedAt: date, source })),
  pullRequest: pullRequest.nullable(),
  relatedPullRequests: z.array(relatedPullRequest),
  updatedAt: date,
});

export const createHttpServerProjectItemDetailGateway = (
  fetchRequest: typeof fetch,
  accessToken: string,
): ServerProjectItemDetailGateway => ({
  readProjectItemDetail: async (pjcode, projectItemId) => {
    const path = `/v2/api/projects/${encodeURIComponent(pjcode)}/items/${encodeURIComponent(projectItemId)}/detail?k=${encodeURIComponent(accessToken)}`;
    let response: Response;
    try {
      response = await fetchRequest(path, { credentials: 'same-origin' });
    } catch {
      console.warn('Unable to reach project item detail server');
      return { kind: 'notReached' };
    }
    if (response.status === 404) return { kind: 'notFound' };
    if (response.status === 429 || response.status >= 500) {
      console.warn(`Project item detail server returned ${response.status}`);
      return { kind: 'notReached' };
    }
    if (response.status !== 200)
      throw new Error(
        `Unexpected project item detail response status ${response.status}`,
      );
    const parsed = responseSchema.parse(await response.json());
    return {
      kind: 'found',
      detail: {
        ...(parsed.issueOperationsEnabled === undefined
          ? {}
          : { issueOperationsEnabled: parsed.issueOperationsEnabled }),
        projectItemId: parsed.projectItemId,
        body: parsed.body,
        updatedAt: new Date(parsed.updatedAt),
        url: parsed.url,
        title: parsed.title,
        labels: parsed.labels,
        state: parsed.state,
        stateReason: parsed.stateReason,
        crossReferences: parsed.crossReferences.map((reference) => ({
          referencedAt: new Date(reference.referencedAt),
          source: reference.source,
        })),
        pullRequest:
          parsed.pullRequest === null
            ? null
            : {
                ...parsed.pullRequest,
                commits: parsed.pullRequest.commits.map((commit) => ({
                  ...commit,
                  authoredAt: new Date(commit.authoredAt),
                })),
              },
        relatedPullRequests: parsed.relatedPullRequests.map((pullRequest) => ({
          ...pullRequest,
          createdAt: new Date(pullRequest.createdAt),
          commits: pullRequest.commits.map((commit) => ({
            ...commit,
            authoredAt: new Date(commit.authoredAt),
          })),
        })),
      },
      comments: parsed.comments.map((comment) => ({
        ...comment,
        projectItemId,
        createdAt: new Date(comment.createdAt),
      })),
    };
  },
});
