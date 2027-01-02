import type { ConsoleProjectPreparationLimit } from '../domain/consoleProjectPreparationLimit';
import type { ConsoleProjectPreparationLimitSource } from './adapter-interface/consoleProjectPreparationLimitSource';

export type ConsoleProjectPreparationLimitListDependencies = {
  projectPreparationLimitSource: ConsoleProjectPreparationLimitSource;
};

export const consoleProjectPreparationLimitList =
  ({
    projectPreparationLimitSource,
  }: ConsoleProjectPreparationLimitListDependencies) =>
  async (): Promise<ConsoleProjectPreparationLimit[]> => {
    const projectCodes = await projectPreparationLimitSource.listProjectCodes();
    const projects =
      projectPreparationLimitSource.listProjects === undefined
        ? []
        : await projectPreparationLimitSource.listProjects();
    const projectNamesByCode = new Map(
      projects.map((project) => [project.pjcode, project.name]),
    );
    const results = await Promise.all(
      projectCodes.map(async (pjcode) => {
        try {
          return {
            pjcode,
            ...(projectNamesByCode.has(pjcode)
              ? { name: projectNamesByCode.get(pjcode) }
              : {}),
            maximumPreparingIssuesCount:
              await projectPreparationLimitSource.readMaximumPreparingIssuesCount(
                pjcode,
              ),
          };
        } catch (error) {
          return { pjcode, error };
        }
      }),
    );
    const failures = results.filter(
      (result): result is { pjcode: string; error: unknown } =>
        'error' in result,
    );
    if (failures.length > 0) {
      throw new AggregateError(
        failures.map(({ error }) => error),
        `Failed to read preparation limits for ${failures
          .map(({ pjcode }) => pjcode)
          .join(', ')}`,
      );
    }
    return results.filter(
      (result): result is ConsoleProjectPreparationLimit =>
        !('error' in result),
    );
  };
