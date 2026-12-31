import type { IssueRepository } from '../adapter-interfaces/IssueRepository';
import type { ConsoleTabsRepository } from '../adapter-interfaces/ConsoleTabsRepository';

type ConsoleTabsRepositoryIssueUpdateSync = Pick<
  ConsoleTabsRepository,
  'listRepositoryNamesWithOwner' | 'patchIssueUpdates'
> &
  Partial<
    Pick<
      ConsoleTabsRepository,
      | 'readIssueUpdateWatermark'
      | 'writeIssueUpdateWatermark'
      | 'writeIssueUpdateWatermarks'
    >
  >;

export class ConsoleListItemIssueUpdateSyncUseCase {
  private readonly fallbackSinceByRepository = new Map<string, Date>();
  private readonly settledWatermarkByRepository = new Map<string, Date>();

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

  syncRepository = (repositoryNameWithOwner: string): Promise<void> =>
    this.syncRepositories([repositoryNameWithOwner]);

  syncRepositories = async (
    repositoryNamesWithOwner: string[],
    settle: (repositoryNameWithOwner: string) => void = () => undefined,
  ): Promise<void> => {
    const repositories = this.listConsoleTabsRepositories();
    const failedRepositories: string[] = [];
    try {
      await Promise.all(
        repositoryNamesWithOwner.map(async (repositoryNameWithOwner) => {
          try {
            const watermark = await this.syncOneRepository(
              repositories,
              repositoryNameWithOwner,
            );
            if (watermark !== null) {
              this.settledWatermarkByRepository.set(
                repositoryNameWithOwner,
                watermark,
              );
            }
          } catch {
            failedRepositories.push(repositoryNameWithOwner);
          } finally {
            settle(repositoryNameWithOwner);
          }
        }),
      );
    } finally {
      this.writeSettledWatermarks(repositories);
    }
    if (failedRepositories.length > 0) {
      throw new Error(
        `Issue update listing failed or patch failed for repositories: ${failedRepositories.join(', ')}`,
      );
    }
  };

  private writeSettledWatermarks = (
    repositories: ConsoleTabsRepositoryIssueUpdateSync[],
  ): void => {
    const settled = new Map(this.settledWatermarkByRepository);
    if (settled.size === 0) return;
    for (const repository of repositories) {
      if (typeof repository.writeIssueUpdateWatermarks !== 'function') continue;
      const boardNames = new Set(repository.listRepositoryNamesWithOwner());
      const boardWatermarks = new Map(
        [...settled].filter(([name]) => boardNames.has(name)),
      );
      if (boardWatermarks.size > 0) {
        repository.writeIssueUpdateWatermarks(boardWatermarks);
      }
    }
    for (const repositoryNameWithOwner of settled.keys()) {
      this.settledWatermarkByRepository.delete(repositoryNameWithOwner);
    }
  };

  private syncOneRepository = async (
    repositories: ConsoleTabsRepositoryIssueUpdateSync[],
    repositoryNameWithOwner: string,
  ): Promise<Date | null> => {
    const watermarks = repositories
      .filter((repository) =>
        repository
          .listRepositoryNamesWithOwner()
          .includes(repositoryNameWithOwner),
      )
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
      this.settledWatermarkByRepository.get(repositoryNameWithOwner) ??
      storedSince ??
      this.fallbackSinceByRepository.get(repositoryNameWithOwner) ??
      new Date(this.now().getTime() - 2 * 60 * 60 * 1000);
    const updates = await this.resolveIssueRepository(
      repositoryNameWithOwner,
    ).listRecentlyUpdatedIssues(repositoryNameWithOwner, since);
    if (updates.length === 0) {
      this.fallbackSinceByRepository.set(repositoryNameWithOwner, since);
      return since;
    }
    const allRepositoriesPatched = repositories.every(
      (repository) => repository.patchIssueUpdates(updates) !== false,
    );
    if (!allRepositoriesPatched) return null;
    const newestUpdatedAt = updates.reduce(
      (newest, update) =>
        update.updatedAt > newest ? update.updatedAt : newest,
      updates[0].updatedAt,
    );
    this.fallbackSinceByRepository.set(
      repositoryNameWithOwner,
      newestUpdatedAt,
    );
    return newestUpdatedAt;
  };
}
