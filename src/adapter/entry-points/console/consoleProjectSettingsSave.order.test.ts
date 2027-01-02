import { mock } from 'jest-mock-extended';
import type { Project } from '../../../domain/entities/Project';
import type { ConsoleOperationContext } from './consoleOperationApi';
import { handleProjectMaxPreparingUpdate } from './consoleOperationApi';
import * as projectConfig from '../cli/projectConfig';

test('applies concurrent saves for one project in request arrival order', async () => {
  const context = mock<ConsoleOperationContext>();
  const project = mock<Project>();
  project.id = 'PVT_project';
  project.url = 'https://github.com/orgs/acme/projects/1';
  context.resolveProject.mockResolvedValue({ pjcode: 'acme', project });
  context.isPjcodeConfigured.mockReturnValue(true);
  context.consoleDataOutputDir = null;
  let resolveFirstWriteStarted!: () => void;
  const firstWriteStarted = new Promise<void>((resolve) => {
    resolveFirstWriteStarted = resolve;
  });
  let releaseFirstWrite!: () => void;
  const firstWrite = new Promise<void>((resolve) => {
    releaseFirstWrite = resolve;
  });
  const writtenCounts: number[] = [];
  const fetchProjectReadmeSpy = jest
    .spyOn(projectConfig, 'fetchProjectReadme')
    .mockResolvedValue('# Project\n');
  const updateProjectV2ReadmeSpy = jest
    .spyOn(projectConfig, 'updateProjectV2Readme')
    .mockImplementation(async (_projectId, readme) => {
      const match = readme.match(/maximumPreparingIssuesCount:\s*(\d+)/);
      writtenCounts.push(Number(match?.[1]));
      if (writtenCounts.length === 1) {
        resolveFirstWriteStarted();
        await firstWrite;
      }
    });
  try {
    const first = handleProjectMaxPreparingUpdate(context, () => 'token', {
      actionId: 'settings-first',
      pjcode: 'acme',
      maximumPreparingIssuesCount: 4,
    });
    await firstWriteStarted;
    const second = handleProjectMaxPreparingUpdate(context, () => 'token', {
      actionId: 'settings-second',
      pjcode: 'acme',
      maximumPreparingIssuesCount: 5,
    });
    await Promise.resolve();
    expect(writtenCounts).toEqual([4]);
    releaseFirstWrite();
    await expect(first).resolves.toEqual({
      statusCode: 200,
      body: { ok: true },
    });
    await expect(second).resolves.toEqual({
      statusCode: 200,
      body: { ok: true },
    });
    expect(writtenCounts).toEqual([4, 5]);
  } finally {
    fetchProjectReadmeSpy.mockRestore();
    updateProjectV2ReadmeSpy.mockRestore();
  }
});
