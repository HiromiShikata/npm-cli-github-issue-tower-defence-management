import type { Issue } from '../../../domain/entities/Issue';
import type { IssueRepository } from '../../../domain/usecases/adapter-interfaces/IssueRepository';
import type { ConsoleSyncPullRequestInfo } from '../console/consoleSyncPayload';
import {
  handlePrCommits,
  handlePrFiles,
  handlePullRequestStatus,
  PullRequestStatusCache,
} from '../console/consoleReadApi';

type WarmPullRequest = Pick<Issue, 'url' | 'isPr' | 'isClosed'> &
  Partial<Pick<Issue, 'updatedAt'>>;

type FilesAndCommits = { files: unknown; commits: unknown };

const filesAndCommitsByRevision = new Map<string, FilesAndCommits>();

const revisionKeyOf = (pullRequest: WarmPullRequest): string | null =>
  pullRequest.updatedAt === undefined
    ? null
    : `${pullRequest.url}@${pullRequest.updatedAt.toISOString()}`;

const bodyOf = (response: { statusCode: number; body: unknown }): unknown =>
  response.statusCode === 200 ? response.body : null;

// Reads the files, commits and CI status of every open pull request on the
// board so the sync payload carries them to the device. It runs in the
// scheduled cycle, never in a console request. Files and commits are reused
// until the pull request is updated.
export const warmConsolePullRequestInfo = async (
  pullRequests: readonly WarmPullRequest[],
  repository: IssueRepository,
): Promise<Record<string, ConsoleSyncPullRequestInfo>> => {
  const result: Record<string, ConsoleSyncPullRequestInfo> = {};
  for (const pullRequest of pullRequests) {
    if (!pullRequest.isPr || pullRequest.isClosed) continue;
    try {
      const revisionKey = revisionKeyOf(pullRequest);
      let filesAndCommits =
        revisionKey === null
          ? undefined
          : filesAndCommitsByRevision.get(revisionKey);
      if (filesAndCommits === undefined) {
        const [files, commits] = await Promise.all([
          handlePrFiles(repository, pullRequest.url),
          handlePrCommits(repository, pullRequest.url),
        ]);
        filesAndCommits = { files: bodyOf(files), commits: bodyOf(commits) };
        if (
          revisionKey !== null &&
          filesAndCommits.files !== null &&
          filesAndCommits.commits !== null
        )
          filesAndCommitsByRevision.set(revisionKey, filesAndCommits);
      }
      if (filesAndCommits.files === null || filesAndCommits.commits === null)
        continue;
      const status = await handlePullRequestStatus(
        repository,
        new PullRequestStatusCache(),
        pullRequest.url,
      );
      result[pullRequest.url] = {
        files: filesAndCommits.files,
        commits: filesAndCommits.commits,
        status: bodyOf(status),
      };
    } catch {
      continue;
    }
  }
  return result;
};
