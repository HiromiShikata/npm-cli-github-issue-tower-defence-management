import type { IssueRepository } from '../adapter-interfaces/IssueRepository';
import type { ConsoleTabsRepository } from '../adapter-interfaces/ConsoleTabsRepository';

export class ConsoleListItemIssueUpdateSyncUseCase {
  constructor(
    private readonly resolveIssueRepository: (
      repositoryNameWithOwner: string,
    ) => Required<Pick<IssueRepository, 'listRecentlyUpdatedIssues'>>,
    private readonly consoleTabsRepository: Required<
      Pick<
        ConsoleTabsRepository,
        'listRepositoryNamesWithOwner' | 'patchIssueUpdates'
      >
    >,
  ) {}

  run = async (): Promise<void> => {
    const repositoryNames =
      this.consoleTabsRepository.listRepositoryNamesWithOwner();
    const results = await Promise.allSettled(
      repositoryNames.map(async (repositoryNameWithOwner) => ({
        repositoryNameWithOwner,
        updates: await this.resolveIssueRepository(
          repositoryNameWithOwner,
        ).listRecentlyUpdatedIssues(repositoryNameWithOwner),
      })),
    );
    const updates = results.flatMap((result) =>
      result.status === 'fulfilled' ? result.value.updates : [],
    );
    this.consoleTabsRepository.patchIssueUpdates(updates);
    const failures = results.flatMap((result, index) =>
      result.status === 'rejected'
        ? [
            `${repositoryNames[index]}: ${
              result.reason instanceof Error
                ? result.reason.message
                : String(result.reason)
            }`,
          ]
        : [],
    );
    if (failures.length > 0) {
      throw new Error(
        `Issue update synchronization failed: ${failures.join('; ')}`,
      );
    }
  };
}
