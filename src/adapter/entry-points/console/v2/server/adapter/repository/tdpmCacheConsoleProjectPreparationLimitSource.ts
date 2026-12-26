import type { ConsoleProjectPreparationLimitSource } from '../../usecase/adapter-interface/consoleProjectPreparationLimitSource';
import type { TdpmConsoleProjectSettingsReader } from './tdpmConsoleProjectSettingsReader';

export const createTdpmCacheConsoleProjectPreparationLimitSource = (input: {
  listProjectCodes: () => Promise<string[]>;
  resolveProjectUrl: (projectCode: string) => Promise<string | null>;
  settingsReader: Pick<
    TdpmConsoleProjectSettingsReader,
    'readMaximumPreparingIssuesCount'
  >;
}): ConsoleProjectPreparationLimitSource => ({
  listProjectCodes: input.listProjectCodes,
  readMaximumPreparingIssuesCount: async (pjcode) => {
    const projectUrl = await input.resolveProjectUrl(pjcode);
    if (projectUrl === null)
      throw new Error(`project ${pjcode} is not configured`);
    return input.settingsReader.readMaximumPreparingIssuesCount(
      pjcode,
      projectUrl,
    );
  },
});
