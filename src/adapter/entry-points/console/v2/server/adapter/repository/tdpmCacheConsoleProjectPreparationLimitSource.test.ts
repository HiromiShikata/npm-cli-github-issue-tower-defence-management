import { createTdpmCacheConsoleProjectPreparationLimitSource } from './tdpmCacheConsoleProjectPreparationLimitSource';

describe('createTdpmCacheConsoleProjectPreparationLimitSource', () => {
  it('delegates project codes and resolves the project URL before reading its limit', async () => {
    const listProjectCodes = jest
      .fn()
      .mockResolvedValue(['project-b', 'project-a']);
    const resolveProjectUrl = jest
      .fn()
      .mockResolvedValue('https://github.com/users/owner/projects/7');
    const readMaximumPreparingIssuesCount = jest.fn().mockResolvedValue(12);
    const source = createTdpmCacheConsoleProjectPreparationLimitSource({
      listProjectCodes,
      resolveProjectUrl,
      settingsReader: { readMaximumPreparingIssuesCount },
    });

    await expect(source.listProjectCodes()).resolves.toEqual([
      'project-b',
      'project-a',
    ]);
    await expect(
      source.readMaximumPreparingIssuesCount('project-b'),
    ).resolves.toBe(12);
    expect(listProjectCodes).toHaveBeenCalledTimes(1);
    expect(resolveProjectUrl).toHaveBeenCalledWith('project-b');
    expect(readMaximumPreparingIssuesCount).toHaveBeenCalledWith(
      'project-b',
      'https://github.com/users/owner/projects/7',
    );
  });

  it('rejects an unresolved project without reading settings', async () => {
    const readMaximumPreparingIssuesCount = jest.fn();
    const source = createTdpmCacheConsoleProjectPreparationLimitSource({
      listProjectCodes: async () => [],
      resolveProjectUrl: async () => null,
      settingsReader: { readMaximumPreparingIssuesCount },
    });

    await expect(
      source.readMaximumPreparingIssuesCount('missing-project'),
    ).rejects.toThrow('project missing-project is not configured');
    expect(readMaximumPreparingIssuesCount).not.toHaveBeenCalled();
  });
});
