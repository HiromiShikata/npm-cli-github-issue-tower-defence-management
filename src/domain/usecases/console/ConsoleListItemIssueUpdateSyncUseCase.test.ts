import { ConsoleListItemIssueUpdateSyncUseCase } from './ConsoleListItemIssueUpdateSyncUseCase';

describe('ConsoleListItemIssueUpdateSyncUseCase', () => {
  it('syncs every repository and patches successes even when one repository fails', async () => {
    const calls: string[] = [];
    const repository = (name: string) => ({
      listRecentlyUpdatedIssues: jest.fn(async () => {
        calls.push(name);
        if (name === 'acme/failing') throw new Error('acme/failing unavailable');
        return [{ url: `https://github.com/${name}/issues/1`, updatedAt: new Date('2026-12-28T00:00:00Z'), commentCount: 1 }];
      }),
    });
    const patchIssueUpdates = jest.fn();
    const useCase = new ConsoleListItemIssueUpdateSyncUseCase(
      (name) => repository(name),
      { listRepositoryNamesWithOwner: () => ['acme/ok', 'acme/failing'], patchIssueUpdates },
    );
    await expect(useCase.run()).rejects.toThrow(/acme\/failing/);
    expect(calls).toEqual(['acme/ok', 'acme/failing']);
    expect(patchIssueUpdates).toHaveBeenCalledWith([
      expect.objectContaining({ url: 'https://github.com/acme/ok/issues/1' }),
    ]);
  });
});
