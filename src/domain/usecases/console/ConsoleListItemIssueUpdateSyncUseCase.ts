import type { IssueRepository } from '../adapter-interfaces/IssueRepository';
import type { ConsoleTabsRepository } from '../adapter-interfaces/ConsoleTabsRepository';

export class ConsoleListItemIssueUpdateSyncUseCase {
  constructor(
    private readonly resolveIssueRepository: (
      repositoryNameWithOwner: string,
    ) => Pick<IssueRepository, 'listRecentlyUpdatedIssues'>,
    private readonly listConsoleTabsRepositories: () => Pick<
      ConsoleTabsRepository,
      'listRepositoryNamesWithOwner' | 'patchIssueUpdates'
    >[],
  ) {
    this.watermarks = new Map();
  }

  private readonly watermarks: Map<string, Date | null>;

  listRepositoryNamesWithOwner = (): string[] => [
    ...new Set(
      this.listConsoleTabsRepositories().flatMap((repository) =>
        repository.listRepositoryNamesWithOwner(),
      ),
    ),
  ];

  syncRepository = async (repositoryNameWithOwner: string): Promise<void> => {
    const since = this.watermarks.get(repositoryNameWithOwner) ?? null;
    const updates = await this.resolveIssueRepository(
      repositoryNameWithOwner,
    ).listRecentlyUpdatedIssues(repositoryNameWithOwner, since);
    for (const repository of this.listConsoleTabsRepositories()) {
      repository.patchIssueUpdates(updates);
    }
    if (updates.length === 0) return;
    const newestUpdatedAt = updates.reduce(
      (newest, update) =>
        update.updatedAt > newest ? update.updatedAt : newest,
      updates[0].updatedAt,
    );
    this.watermarks.set(repositoryNameWithOwner, newestUpdatedAt);
  };
}
