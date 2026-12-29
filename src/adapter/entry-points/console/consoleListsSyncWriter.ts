import type { Project } from '../../../domain/entities/Project';
import type { Issue } from '../../../domain/entities/Issue';
import { writeConsoleLists } from '../handlers/consoleListsWriter';
import {
  consoleListsProjectConfigPath,
  readConsoleListsProjectSettings,
} from './consoleListsProjectSettings';
import type { ConsoleListsSyncWriter } from './consoleStatusLabelSync';

export const createConsoleListsSyncWriter =
  (params: {
    consoleDataOutputDir: string;
    projectConfigDirectory: string | null;
  }): ConsoleListsSyncWriter =>
  ({ pjcode, project, issues, generatedAt }): boolean => {
    if (params.projectConfigDirectory === null) return false;
    const settings = readConsoleListsProjectSettings(
      consoleListsProjectConfigPath(params.projectConfigDirectory, pjcode),
    );
    if (settings.manager === null) return false;
    return writeConsoleLists({
      consoleDataOutputDir: params.consoleDataOutputDir,
      pjcode,
      assigneeLogin: settings.manager,
      project,
      issues,
      generatedAt,
      workflowBlockerStoryName: settings.workflowBlockerStoryName,
      consoleVisibleAssigneeLogins: settings.consoleVisibleAssigneeLogins,
      urlOfStoryView: settings.urlOfStoryView,
      defaultTaskNameWithOwner: settings.defaultTaskNameWithOwner,
    });
  };
