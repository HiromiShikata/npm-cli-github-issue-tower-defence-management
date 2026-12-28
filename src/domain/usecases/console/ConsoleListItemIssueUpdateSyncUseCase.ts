import type { IssueRepository } from '../adapter-interfaces/IssueRepository';
import type { ConsoleTabsRepository } from '../adapter-interfaces/ConsoleTabsRepository';

type ConsoleTabsRepositoryIssueUpdateSync = Pick<
  ConsoleTabsRepository,
  'listRepositoryNamesWithOwner' | 'patchIssueUpdates'
> &
  Partial<
    Pick<
      ConsoleTabsRepository,
      'readIssueUpdateWatermark' | 'writeIssueUpdateWatermark'
    >
  >;

export class ConsoleListItemIssueUpdateSyncUseCase {
  constructor(
    private readonly resolveIssueRepository: (
      repositoryNameWithOwner: string,
    ) => Pick<IssueRepository, 'listRecentlyUpdatedIssues'>,
    private readonly listConsoleTabsRepositories: () => ConsoleTabsRepositoryIssueUpdateSync[],
  ) {}

  listRepositoryNamesWithOwner = (): string[] => [
    ...new Set(
      this.listConsoleTabsRepositories().flatMap((repository) =>
        repository.listRepositoryNamesWithOwner(),
      ),
    ),
  ];

  syncRepository = async (repositoryNameWithOwner: string): Promise<void> => {
    const repositories = this.listConsoleTabsRepositories();
    const watermarks = repositories
      .map((repository) =>
        typeof repository.readIssueUpdateWatermark === 'function'
          ? repository.readIssueUpdateWatermark(repositoryNameWithOwner)
          : null,
      )
      .filter((watermark): watermark is Date => watermark !== null);
    const since = watermarks.reduce<Date | null>(
      (oldest, watermark) =>
        oldest === null || watermark < oldest ? watermark : oldest,
      null,
    );
    const updates = await this.resolveIssueRepository(
      repositoryNameWithOwner,
    ).listRecentlyUpdatedIssues(repositoryNameWithOwner, since);
    for (const repository of repositories) {
      repository.patchIssueUpdates(updates);
    }
    if (updates.length === 0) return;
    const newestUpdatedAt = updates.reduce(
      (newest, update) =>
        update.updatedAt > newest ? update.updatedAt : newest,
      updates[0].updatedAt,
    );
    for (const repository of repositories) {
      if (typeof repository.writeIssueUpdateWatermark === 'function') {
        repository.writeIssueUpdateWatermark(
          repositoryNameWithOwner,
          newestUpdatedAt,
        );
      }
    }
  };
}
