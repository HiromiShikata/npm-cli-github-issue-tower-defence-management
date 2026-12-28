import type { IssueUpdate } from '../../entities/IssueUpdate';
import { ConsoleListItemIssueUpdateSyncUseCase } from './ConsoleListItemIssueUpdateSyncUseCase';

const update = (
  repositoryNameWithOwner: string,
  minute: number,
): IssueUpdate => ({
  url: `https://github.com/${repositoryNameWithOwner}/issues/1`,
  updatedAt: new Date(`2026-12-28T00:${String(minute).padStart(2, '0')}:00Z`),
  commentCount: minute,
});

describe('ConsoleListItemIssueUpdateSyncUseCase', () => {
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
    );

    await expect(useCase.syncRepository('acme/one')).rejects.toThrow(
      'listing failed',
    );
    expect(list).toHaveBeenLastCalledWith('acme/one', null);
    await expect(useCase.syncRepository('acme/one')).rejects.toThrow(
      'patch failed',
    );
    expect(list).toHaveBeenLastCalledWith('acme/one', null);
    await expect(useCase.syncRepository('acme/one')).resolves.toBeUndefined();
    expect(list).toHaveBeenLastCalledWith('acme/one', null);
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
});
