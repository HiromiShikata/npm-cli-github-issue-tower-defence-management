import type { ConsoleProjectPreparationLimit } from '../domain/consoleProjectPreparationLimit';
import type { ConsoleProjectPreparationLimitSource } from './adapter-interface/consoleProjectPreparationLimitSource';
import { consoleProjectPreparationLimitList } from './consoleProjectPreparationLimitList';

describe('consoleProjectPreparationLimitList', () => {
  it('lists every project in source order with its current limit', async () => {
    const calls: string[] = [];
    const source: ConsoleProjectPreparationLimitSource = {
      listProjectCodes: async () => ['project-b', 'project-a'],
      readMaximumPreparingIssuesCount: async (projectCode) => {
        calls.push(projectCode);
        return projectCode === 'project-b' ? 12 : null;
      },
    };

    await expect(
      consoleProjectPreparationLimitList({
        projectPreparationLimitSource: source,
      })(),
    ).resolves.toEqual<ConsoleProjectPreparationLimit[]>([
      { pjcode: 'project-b', maximumPreparingIssuesCount: 12 },
      { pjcode: 'project-a', maximumPreparingIssuesCount: null },
    ]);
    expect(calls).toEqual(['project-b', 'project-a']);
  });

  it('attempts every project and aggregates failures by project code', async () => {
    const firstError = new Error('first failed');
    const secondError = new Error('second failed');
    const calls: string[] = [];
    const source: ConsoleProjectPreparationLimitSource = {
      listProjectCodes: async () => ['project-a', 'project-b', 'project-c'],
      readMaximumPreparingIssuesCount: async (projectCode) => {
        calls.push(projectCode);
        if (projectCode === 'project-a') throw firstError;
        if (projectCode === 'project-c') throw secondError;
        return 3;
      },
    };

    const result = consoleProjectPreparationLimitList({
      projectPreparationLimitSource: source,
    })();

    await expect(result).rejects.toBeInstanceOf(AggregateError);
    await expect(result).rejects.toMatchObject({
      message: expect.stringContaining('project-a'),
      errors: [firstError, secondError],
    });
    await expect(result).rejects.toMatchObject({
      message: expect.stringContaining('project-c'),
    });
    expect(calls).toEqual(['project-a', 'project-b', 'project-c']);
  });
});
