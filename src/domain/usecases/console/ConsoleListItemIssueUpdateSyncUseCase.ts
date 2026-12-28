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
    ) => {
      listRecentlyUpdatedIssues: (
        repositoryNameWithOwner: string,
        since: Date | null,
      ) => ReturnType<IssueRepository['listRecentlyUpdatedIssues']>;
    },
    private readonly listConsoleTabsRepositories: () => ConsoleTabsRepositoryIssueUpdateSync[],
    private readonly now: () => Date = () => new Date(),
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
    const storedSince = watermarks.reduce<Date | null>(
      (oldest, watermark) =>
        oldest === null || watermark < oldest ? watermark : oldest,
      null,
    );
    const since =
      storedSince ?? new Date(this.now().getTime() - 2 * 60 * 60 * 1000);
    const updates = await this.resolveIssueRepository(
      repositoryNameWithOwner,
    ).listRecentlyUpdatedIssues(repositoryNameWithOwner, since);
    if (updates.length === 0) return;
    for (const repository of repositories) {
      repository.patchIssueUpdates(updates);
    }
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
