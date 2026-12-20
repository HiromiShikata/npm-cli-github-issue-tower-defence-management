import type { Issue } from '../../../domain/entities/Issue';
import type { IssueRepository } from '../../../domain/usecases/adapter-interfaces/IssueRepository';
import type { ConsoleSyncPullRequestInfo } from '../console/consoleSyncPayload';
import {
  handlePrCommits,
  handlePrFiles,
  handlePullRequestStatus,
  PullRequestStatusCache,
} from '../console/consoleReadApi';

type FilesAndCommits = { files: unknown; commits: unknown };

type WarmPullRequest = Pick<Issue, 'url' | 'isPr' | 'isClosed'> &
  Partial<Pick<Issue, 'updatedAt'>> & {
    unchangedFilesAndCommits?: FilesAndCommits;
  };

const filesAndCommitsByRevision = new Map<string, FilesAndCommits>();

const revisionKeyOf = (pullRequest: WarmPullRequest): string | null =>
  pullRequest.updatedAt === undefined
    ? null
    : `${pullRequest.url}@${pullRequest.updatedAt.toISOString()}`;

const bodyOf = (response: { statusCode: number; body: unknown }): unknown =>
  response.statusCode === 200 ? response.body : null;

export const warmConsolePullRequestInfo = async (
  pullRequests: readonly WarmPullRequest[],
  repository: IssueRepository,
  reportFailure: (message: string) => void = (message) =>
    console.error(message),
): Promise<Record<string, ConsoleSyncPullRequestInfo>> => {
  const result: Record<string, ConsoleSyncPullRequestInfo> = {};
  for (const pullRequest of pullRequests) {
    if (!pullRequest.isPr || pullRequest.isClosed) continue;
    try {
      const revisionKey = revisionKeyOf(pullRequest);
      let filesAndCommits =
        pullRequest.unchangedFilesAndCommits ??
        (revisionKey === null
          ? undefined
          : filesAndCommitsByRevision.get(revisionKey));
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
      if (filesAndCommits.files === null || filesAndCommits.commits === null) {
        reportFailure(
          `The files or commits of ${pullRequest.url} could not be read for the console sync; the previous copy is kept.`,
        );
        continue;
      }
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
    } catch (error) {
      reportFailure(
        `Failed to read the pull request information of ${pullRequest.url} for the console sync; the previous copy is kept: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }
  return result;
};
