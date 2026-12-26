import {
  consoleListsProjectConfigPath,
  readConsoleListsProjectSettings,
} from '../../../../../cli/consoleListsProjectSettings';
import {
  isProjectReadmeDiskCache,
  parseProjectReadmeConfig,
  projectReadmeDiskCacheKey,
} from '../../../../../cli/projectConfig';
import type { LocalStorageCacheRepository } from '../../../../../../repositories/LocalStorageCacheRepository';

export type ConsoleProjectSettingsFields = {
  assigneeLogin?: string;
  visibleAssigneeLogins?: string[];
  workflowBlockerStoryName?: string | null;
};

export type TdpmConsoleProjectSettingsReader = {
  readSettings: (pjcode: string) => Promise<ConsoleProjectSettingsFields>;
  readMaximumPreparingIssuesCount: (
    pjcode: string,
    projectUrl: string,
  ) => Promise<number | null>;
};

export const createTdpmConsoleProjectSettingsReader = (input: {
  consoleProjectConfigDirectory: string | null;
  readmeCacheOf: (
    pjcode: string,
  ) => Pick<LocalStorageCacheRepository, 'getSingle'>;
}): TdpmConsoleProjectSettingsReader => ({
  readSettings: async (pjcode) => {
    if (input.consoleProjectConfigDirectory === null) return {};
    const configPath = consoleListsProjectConfigPath(
      input.consoleProjectConfigDirectory,
      pjcode,
    );
    const settings = readConsoleListsProjectSettings(configPath);
    return {
      ...(settings.manager === null ? {} : { assigneeLogin: settings.manager }),
      ...(settings.consoleVisibleAssigneeLogins === null
        ? {}
        : { visibleAssigneeLogins: settings.consoleVisibleAssigneeLogins }),
      workflowBlockerStoryName: settings.workflowBlockerStoryName,
    };
  },
  readMaximumPreparingIssuesCount: async (pjcode, projectUrl) => {
    const cached = await input
      .readmeCacheOf(pjcode)
      .getSingle(projectReadmeDiskCacheKey(projectUrl));
    if (!isProjectReadmeDiskCache(cached) || cached.readme === null)
      return null;
    return (
      parseProjectReadmeConfig(cached.readme, projectUrl)
        .maximumPreparingIssuesCount ?? null
    );
  },
});
