import type { Project } from '../../../domain/entities/Project';
import {
  fetchProjectReadme,
  setProjectReadmeMaxPreparingIssuesCount,
  updateProjectV2Readme,
} from '../cli/projectConfig';
import { extractProjectOwner } from './consoleGithubTokenResolver';

export type ProjectSettingsWriteTarget = {
  updateMaxPreparingIssuesCount(project: Project, count: number): Promise<void>;
};

export const createProjectSettingsWriteTarget = (
  resolveGithubToken: (owner: string) => string,
): ProjectSettingsWriteTarget => ({
  updateMaxPreparingIssuesCount: async (project, count) => {
    const owner = extractProjectOwner(project.url);
    if (owner === null) {
      throw new Error('cannot determine project owner from project URL');
    }
    const token = resolveGithubToken(owner);
    const readme = await fetchProjectReadme(project.url, token);
    const updatedReadme = setProjectReadmeMaxPreparingIssuesCount(
      readme ?? '',
      count,
    );
    await updateProjectV2Readme(project.id, updatedReadme, token);
  },
});
