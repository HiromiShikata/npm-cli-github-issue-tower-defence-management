import type { LocalCommandRunner } from '../../domain/usecases/adapter-interfaces/LocalCommandRunner';

const issueUrlOfCommentUrl = (commentUrl: string): string =>
  commentUrl.split('#')[0];

export class GhCliRecentlyCommentedIssueUrlRepository {
  constructor(
    private readonly commandRunner: LocalCommandRunner,
    private readonly repositoryNames: readonly string[],
  ) {}

  listRecentlyCommentedIssueUrls = async (
    sinceIso: string,
  ): Promise<string[]> => {
    const urls: string[] = [];
    for (const repositoryName of this.repositoryNames) {
      const result = await this.commandRunner.runCommand('gh', [
        'api',
        '--paginate',
        `repos/${repositoryName}/issues/comments?since=${sinceIso}&sort=updated&direction=asc&per_page=100`,
        '--jq',
        '.[].html_url',
      ]);
      if (result.exitCode !== 0)
        throw new Error(
          `listing comments of ${repositoryName} since ${sinceIso} failed (exit ${result.exitCode}): ${result.stderr}`,
        );
      urls.push(
        ...result.stdout
          .split('\n')
          .map((line) => line.trim())
          .filter((line) => line !== '')
          .map(issueUrlOfCommentUrl),
      );
    }
    return [...new Set(urls)];
  };
}
