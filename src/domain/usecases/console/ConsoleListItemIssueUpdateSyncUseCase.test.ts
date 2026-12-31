import type { IssueUpdate } from '../../entities/IssueUpdate';
import { ConsoleListItemIssueUpdateSyncUseCase } from './ConsoleListItemIssueUpdateSyncUseCase';

const update = (
  repositoryNameWithOwner: string,
  minute: number,
): IssueUpdate => ({
  url: `https://github.com/${repositoryNameWithOwner}/issues/1`,
  updatedAt: new Date(Date.parse('2026-12-28T00:00:00Z') + minute * 60_000),
  commentCount: minute,
});

describe('ConsoleListItemIssueUpdateSyncUseCase', () => {
  const now = new Date('2026-12-28T02:00:00Z');

  it('returns the unique union of repositories across all console projects', () => {
    const useCase = new ConsoleListItemIssueUpdateSyncUseCase(jest.fn(), () => [
      {
        listRepositoryNamesWithOwner: () => ['acme/one', 'acme/shared'],
        patchIssueUpdates: jest.fn(),
      },
      {
        listRepositoryNamesWithOwner: () => ['acme/shared', 'acme/two'],
        patchIssueUpdates: jest.fn(),
      },
    ]);
    expect(useCase.listRepositoryNamesWithOwner()).toEqual([
      'acme/one',
      'acme/shared',
      'acme/two',
    ]);
  });

  it('keeps a watermark through listing and patch failures, then covers the missed period', async () => {
    const list = jest
      .fn()
      .mockRejectedValueOnce(new Error('listing failed'))
      .mockResolvedValueOnce([update('acme/one', 2)])
      .mockResolvedValueOnce([update('acme/one', 3)]);
    const patch = jest
      .fn()
      .mockImplementationOnce(() => {
        throw new Error('patch failed');
      })
      .mockImplementationOnce(() => undefined)
      .mockImplementationOnce(() => undefined);
    const tabs = {
      listRepositoryNamesWithOwner: () => ['acme/one'],
      patchIssueUpdates: patch,
    };
    const useCase = new ConsoleListItemIssueUpdateSyncUseCase(
      () => ({ listRecentlyUpdatedIssues: list }),
      () => [tabs],
      () => now,
    );

    await expect(useCase.syncRepository('acme/one')).rejects.toThrow(
      'listing failed',
    );
    expect(list).toHaveBeenLastCalledWith(
      'acme/one',
      new Date('2026-12-28T00:00:00Z'),
    );
    await expect(useCase.syncRepository('acme/one')).rejects.toThrow(
      'patch failed',
    );
    expect(list).toHaveBeenLastCalledWith(
      'acme/one',
      new Date('2026-12-28T00:00:00Z'),
    );
    await expect(useCase.syncRepository('acme/one')).resolves.toBeUndefined();
    expect(list).toHaveBeenLastCalledWith(
      'acme/one',
      new Date('2026-12-28T00:00:00Z'),
    );
  });

  it('does not advance any board watermark when issue listing rejects', async () => {
    const saveFirst = jest.fn();
    const saveSecond = jest.fn();
    const useCase = new ConsoleListItemIssueUpdateSyncUseCase(
      () => ({
        listRecentlyUpdatedIssues: jest
          .fn()
          .mockRejectedValue(new Error('listing failed')),
      }),
      () => [
        {
          listRepositoryNamesWithOwner: () => ['acme/one'],
          patchIssueUpdates: jest.fn(),
          writeIssueUpdateWatermark: saveFirst,
        },
        {
          listRepositoryNamesWithOwner: () => ['acme/one'],
          patchIssueUpdates: jest.fn(),
          writeIssueUpdateWatermark: saveSecond,
        },
      ],
      () => now,
    );

    await expect(useCase.syncRepository('acme/one')).rejects.toThrow(
      'listing failed',
    );

    expect(saveFirst).not.toHaveBeenCalled();
    expect(saveSecond).not.toHaveBeenCalled();
  });

  it('patches an update beyond the first page when no watermark exists', async () => {
    const updates = Array.from({ length: 101 }, (_, index) =>
      update('acme/one', index + 1),
    );
    const list = jest.fn(
      (repositoryNameWithOwner: string, since: Date | null) =>
        Promise.resolve(
          repositoryNameWithOwner === 'acme/one' &&
            since?.getTime() === new Date('2026-12-28T00:00:00Z').getTime()
            ? updates
            : [],
        ),
    );
    const patch = jest.fn();
    const useCase = new ConsoleListItemIssueUpdateSyncUseCase(
      () => ({ listRecentlyUpdatedIssues: list }),
      () => [
        {
          listRepositoryNamesWithOwner: () => ['acme/one'],
          patchIssueUpdates: patch,
        },
      ],
      () => now,
    );

    await useCase.syncRepository('acme/one');

    expect(list).toHaveBeenCalledWith(
      'acme/one',
      new Date('2026-12-28T00:00:00Z'),
    );
    expect(patch).toHaveBeenCalledWith(updates);
  });

  it('does not patch console projects when no updates are returned', async () => {
    const patch = jest.fn();
    const useCase = new ConsoleListItemIssueUpdateSyncUseCase(
      () => ({ listRecentlyUpdatedIssues: jest.fn().mockResolvedValue([]) }),
      () => [
        {
          listRepositoryNamesWithOwner: () => ['acme/one'],
          patchIssueUpdates: patch,
        },
      ],
    );

    await useCase.syncRepository('acme/one');

    expect(patch).not.toHaveBeenCalled();
  });

  it('does not save a watermark when a console project cannot patch updates', async () => {
    const patch = jest.fn().mockReturnValue(false);
    const saveWatermark = jest.fn();
    const useCase = new ConsoleListItemIssueUpdateSyncUseCase(
      () => ({
        listRecentlyUpdatedIssues: jest
          .fn()
          .mockResolvedValue([update('acme/one', 1)]),
      }),
      () => [
        {
          listRepositoryNamesWithOwner: () => ['acme/one'],
          patchIssueUpdates: patch,
          writeIssueUpdateWatermark: saveWatermark,
        },
      ],
    );

    await useCase.syncRepository('acme/one');

    expect(patch).toHaveBeenCalledWith([update('acme/one', 1)]);
    expect(saveWatermark).not.toHaveBeenCalled();
  });

  it('does not save any watermark when one of multiple projects cannot patch updates', async () => {
    const firstPatch = jest.fn();
    const secondPatch = jest.fn().mockReturnValue(false);
    const firstSave = jest.fn();
    const secondSave = jest.fn();
    const useCase = new ConsoleListItemIssueUpdateSyncUseCase(
      () => ({
        listRecentlyUpdatedIssues: jest
          .fn()
          .mockResolvedValue([update('acme/one', 1)]),
      }),
      () => [
        {
          listRepositoryNamesWithOwner: () => ['acme/one'],
          patchIssueUpdates: firstPatch,
          writeIssueUpdateWatermark: firstSave,
        },
        {
          listRepositoryNamesWithOwner: () => ['acme/one'],
          patchIssueUpdates: secondPatch,
          writeIssueUpdateWatermark: secondSave,
        },
      ],
      () => now,
    );

    await useCase.syncRepository('acme/one');

    expect(firstPatch).toHaveBeenCalledWith([update('acme/one', 1)]);
    expect(secondPatch).toHaveBeenCalledWith([update('acme/one', 1)]);
    expect(firstSave).not.toHaveBeenCalled();
    expect(secondSave).not.toHaveBeenCalled();
  });

  it('reuses the fallback watermark after an empty poll when the clock advances', async () => {
    let currentTime = new Date('2026-12-28T02:00:00Z');
    const list = jest.fn().mockResolvedValue([]);
    const useCase = new ConsoleListItemIssueUpdateSyncUseCase(
      () => ({ listRecentlyUpdatedIssues: list }),
      () => [
        {
          listRepositoryNamesWithOwner: () => ['acme/one'],
          patchIssueUpdates: jest.fn(),
        },
      ],
      () => currentTime,
    );

    await useCase.syncRepository('acme/one');
    currentTime = new Date('2026-12-28T02:00:10Z');
    await useCase.syncRepository('acme/one');

    expect(list).toHaveBeenNthCalledWith(
      1,
      'acme/one',
      new Date('2026-12-28T00:00:00Z'),
    );
    expect(list).toHaveBeenNthCalledWith(
      2,
      'acme/one',
      new Date('2026-12-28T00:00:00Z'),
    );
  });

  it('patches every console project and advances only after every patch succeeds', async () => {
    const firstPatch = jest.fn();
    const secondPatch = jest.fn();
    const useCase = new ConsoleListItemIssueUpdateSyncUseCase(
      () => ({
        listRecentlyUpdatedIssues: jest
          .fn()
          .mockResolvedValue([update('acme/shared', 5)]),
      }),
      () => [
        {
          listRepositoryNamesWithOwner: () => ['acme/shared'],
          patchIssueUpdates: firstPatch,
        },
        {
          listRepositoryNamesWithOwner: () => ['acme/shared'],
          patchIssueUpdates: secondPatch,
        },
      ],
    );
    await useCase.syncRepository('acme/shared');
    expect(firstPatch).toHaveBeenCalledWith([update('acme/shared', 5)]);
    expect(secondPatch).toHaveBeenCalledWith([update('acme/shared', 5)]);
  });

  it('uses the oldest stored watermark and writes the newest update to every project', async () => {
    const firstWatermark = new Date('2026-12-28T00:01:00Z');
    const secondWatermark = new Date('2026-12-28T00:02:00Z');
    const list = jest.fn().mockResolvedValue([update('acme/shared', 3)]);
    const firstProjectWrite = jest.fn();
    const secondProjectWrite = jest.fn();
    const firstProject = {
      listRepositoryNamesWithOwner: () => ['acme/shared'],
      patchIssueUpdates: jest.fn(),
      readIssueUpdateWatermark: jest.fn(() => firstWatermark),
      writeIssueUpdateWatermark: firstProjectWrite,
    };
    const secondProject = {
      listRepositoryNamesWithOwner: () => ['acme/shared'],
      patchIssueUpdates: jest.fn(),
      readIssueUpdateWatermark: jest.fn(() => secondWatermark),
      writeIssueUpdateWatermark: secondProjectWrite,
    };
    const useCase = new ConsoleListItemIssueUpdateSyncUseCase(
      () => ({ listRecentlyUpdatedIssues: list }),
      () => [firstProject, secondProject],
    );

    await useCase.syncRepository('acme/shared');

    expect(list).toHaveBeenCalledWith('acme/shared', firstWatermark);
    expect(firstProjectWrite).toHaveBeenCalledWith(
      'acme/shared',
      new Date('2026-12-28T00:03:00Z'),
    );
    expect(secondProjectWrite).toHaveBeenCalledWith(
      'acme/shared',
      new Date('2026-12-28T00:03:00Z'),
    );

    const restartedList = jest.fn().mockResolvedValue([]);
    const restartedProject = {
      listRepositoryNamesWithOwner: () => ['acme/shared'],
      patchIssueUpdates: jest.fn(),
      readIssueUpdateWatermark: jest.fn(() => new Date('2026-12-28T00:03:00Z')),
      writeIssueUpdateWatermark: jest.fn(),
    };
    const restartedUseCase = new ConsoleListItemIssueUpdateSyncUseCase(
      () => ({ listRecentlyUpdatedIssues: restartedList }),
      () => [restartedProject],
    );

    await restartedUseCase.syncRepository('acme/shared');

    expect(restartedList).toHaveBeenCalledWith(
      'acme/shared',
      new Date('2026-12-28T00:03:00Z'),
    );
  });
  it('writes all changed repository watermarks once per board', async () => {
    const write = jest.fn();
    const list = jest.fn((repository: string) =>
      Promise.resolve([
        update(repository, 1),
        update(repository, repository === 'acme/one' ? 3 : 4),
      ]),
    );
    const useCase = new ConsoleListItemIssueUpdateSyncUseCase(
      () => ({ listRecentlyUpdatedIssues: list }),
      () => [
        {
          listRepositoryNamesWithOwner: () => ['acme/one', 'acme/two'],
          patchIssueUpdates: jest.fn(),
          writeIssueUpdateWatermarks: write,
        },
      ],
      () => now,
    ) as ConsoleListItemIssueUpdateSyncUseCase & {
      syncRepositories(names: string[]): Promise<void>;
    };

    await useCase.syncRepositories(['acme/one', 'acme/two']);

    expect(write).toHaveBeenCalledTimes(1);
    expect(write).toHaveBeenCalledWith(
      new Map([
        ['acme/one', update('acme/one', 3).updatedAt],
        ['acme/two', update('acme/two', 4).updatedAt],
      ]),
    );
  });

  it.each([
    { situation: 'listing the second repository fails', listingFails: true },
    { situation: 'patching the second repository stops', listingFails: false },
  ])(
    'never advances the second repository when $situation',
    async ({ listingFails }) => {
      const write = jest.fn();
      const error = new Error('listing failed');
      const list = jest.fn((repository: string) =>
        listingFails && repository === 'acme/two'
          ? Promise.reject(error)
          : Promise.resolve([update(repository, 3)]),
      );
      const patch = jest.fn((updates: IssueUpdate[]) =>
        !listingFails && updates[0].url.includes('acme/two') ? false : true,
      );
      const useCase = new ConsoleListItemIssueUpdateSyncUseCase(
        () => ({ listRecentlyUpdatedIssues: list }),
        () => [
          {
            listRepositoryNamesWithOwner: () => ['acme/one', 'acme/two'],
            patchIssueUpdates: patch,
            writeIssueUpdateWatermarks: write,
          },
        ],
        () => now,
      ) as ConsoleListItemIssueUpdateSyncUseCase & {
        syncRepositories(names: string[]): Promise<void>;
      };

      const sync = useCase.syncRepositories(['acme/one', 'acme/two']);
      if (listingFails) {
        await expect(sync).rejects.toThrow('listing failed');
      } else {
        await sync;
        expect(patch).toHaveBeenCalledWith([update('acme/two', 3)]);
      }
      expect(list).toHaveBeenCalledWith('acme/one', expect.any(Date));
      expect(list).toHaveBeenCalledWith('acme/two', expect.any(Date));
      expect(patch).toHaveBeenCalledWith([update('acme/one', 3)]);
      for (const [watermarks] of write.mock.calls) {
        expect(watermarks.has('acme/two')).toBe(false);
        expect([...watermarks]).toEqual([
          ['acme/one', update('acme/one', 3).updatedAt],
        ]);
      }
    },
  );
});
