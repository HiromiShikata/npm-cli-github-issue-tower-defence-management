import {
  consoleListsProjectConfigPath,
  readConsoleListsProjectSettings,
} from '../../../../../cli/consoleListsProjectSettings';
import { parseProjectReadmeConfig } from '../../../../../cli/projectConfig';
import type { LocalStorageCacheRepository } from '../../../../../../repositories/LocalStorageCacheRepository';

type ConsoleGithubTokenResolver = (repositoryOwner: string) => string;

const projectOwnerOf = (projectUrl: string): string | null => {
  const match = projectUrl.match(
    /^https:\/\/github\.com\/(?:orgs|users)\/([A-Za-z0-9._-]+)\/projects\/\d+/,
  );
  return match ? match[1] : null;
};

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
  ) => Pick<LocalStorageCacheRepository, 'getSingle' | 'setSingle'>;
  resolveGithubToken: ConsoleGithubTokenResolver | null;
  fetchReadme: (
    projectUrl: string,
    token: string,
    cacheRepository: Pick<
      LocalStorageCacheRepository,
      'getSingle' | 'setSingle'
    >,
  ) => Promise<string | null>;
}): TdpmConsoleProjectSettingsReader => ({
  readSettings: async (pjcode) => {
    if (input.consoleProjectConfigDirectory === null) return {};
    let configPath: string;
    try {
      configPath = consoleListsProjectConfigPath(
        input.consoleProjectConfigDirectory,
        pjcode,
      );
    } catch (error) {
      if (
        error instanceof Error &&
        error.message.startsWith('no project config file for ')
      ) {
        console.warn(
          `no project config for ${pjcode}; project settings fields are omitted`,
        );
        return {};
      }
      throw error;
    }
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
    const projectOwner = projectOwnerOf(projectUrl);
    if (projectOwner === null)
      throw new Error(
        `cannot determine project owner from project URL ${projectUrl}`,
      );
    if (input.resolveGithubToken === null)
      throw new Error(`github token is not configured for project ${pjcode}`);
    let readme: string | null;
    try {
      readme = await input.fetchReadme(
        projectUrl,
        input.resolveGithubToken(projectOwner),
        input.readmeCacheOf(pjcode),
      );
    } catch (error) {
      const errorMessage =
        error instanceof Error ? error.message : String(error);
      console.warn(`README fetch failed for ${pjcode}: ${errorMessage}`);
      return null;
    }
    if (readme === null) return null;
    return (
      parseProjectReadmeConfig(readme, projectUrl)
        .maximumPreparingIssuesCount ?? null
    );
  },
});
