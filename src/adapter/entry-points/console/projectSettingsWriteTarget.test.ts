import { mock } from 'jest-mock-extended';
import type { Project } from '../../../domain/entities/Project';
import * as projectConfig from '../cli/projectConfig';
import { createProjectSettingsWriteTarget } from './projectSettingsWriteTarget';

describe('createProjectSettingsWriteTarget', () => {
  const project = mock<Project>({
    id: 'project-id',
    url: 'https://github.com/orgs/acme/projects/18',
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('resolves the project owner token at call time and updates the README count', async () => {
    const resolveGithubToken = jest.fn(() => 'project-token');
    jest
      .spyOn(projectConfig, 'fetchProjectReadme')
      .mockResolvedValue('# Project\n');
    jest
      .spyOn(projectConfig, 'updateProjectV2Readme')
      .mockResolvedValue(undefined);

    const target = createProjectSettingsWriteTarget(resolveGithubToken);
    await target.updateMaxPreparingIssuesCount(project, 8);

    expect(resolveGithubToken).toHaveBeenCalledWith('acme');
    expect(projectConfig.fetchProjectReadme).toHaveBeenCalledWith(
      project.url,
      'project-token',
    );
    expect(projectConfig.updateProjectV2Readme).toHaveBeenCalledWith(
      project.id,
      expect.stringContaining('maximumPreparingIssuesCount: 8'),
      'project-token',
    );
  });

  it('passes through the README rate-limit error without writing', async () => {
    const rateLimitError = new Error('rate limited');
    const resolveGithubToken = jest.fn(() => 'project-token');
    jest
      .spyOn(projectConfig, 'fetchProjectReadme')
      .mockRejectedValue(rateLimitError);
    const updateProjectV2Readme = jest
      .spyOn(projectConfig, 'updateProjectV2Readme')
      .mockResolvedValue(undefined);
    const target = createProjectSettingsWriteTarget(resolveGithubToken);

    await expect(target.updateMaxPreparingIssuesCount(project, 8)).rejects.toBe(
      rateLimitError,
    );
    expect(updateProjectV2Readme).not.toHaveBeenCalled();
  });
});
