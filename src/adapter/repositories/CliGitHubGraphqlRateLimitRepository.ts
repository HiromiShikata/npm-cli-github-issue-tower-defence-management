import type { GitHubGraphqlRateLimitRepository } from '../../domain/usecases/adapter-interfaces/GitHubGraphqlRateLimitRepository';
import type { LocalCommandRunner } from '../../domain/usecases/adapter-interfaces/LocalCommandRunner';

export class CliGitHubGraphqlRateLimitRepository implements GitHubGraphqlRateLimitRepository {
  constructor(private readonly localCommandRunner: LocalCommandRunner) {}

  getRemainingRequestCount = async (): Promise<number | null> => {
    const result = await this.localCommandRunner.runCommand('gh', [
      'api',
      'rate_limit',
      '--cache',
      '60s',
      '--jq',
      '.resources.graphql.remaining',
    ]);
    if (result.exitCode !== 0) {
      return null;
    }
    const trimmed = result.stdout.trim();
    const parsed = Number(trimmed);
    return trimmed !== '' && Number.isInteger(parsed) ? parsed : null;
  };
}
