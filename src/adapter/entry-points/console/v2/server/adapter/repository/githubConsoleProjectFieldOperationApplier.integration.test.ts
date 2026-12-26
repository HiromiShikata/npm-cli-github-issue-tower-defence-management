import os from 'node:os';
import path from 'node:path';
import { ApiV3CheerioRestIssueRepository } from '../../../../../../../adapter/repositories/issue/ApiV3CheerioRestIssueRepository';
import { ApiV3IssueRepository } from '../../../../../../../adapter/repositories/issue/ApiV3IssueRepository';
import { GraphqlProjectItemRepository } from '../../../../../../../adapter/repositories/issue/GraphqlProjectItemRepository';
import { RestIssueRepository } from '../../../../../../../adapter/repositories/issue/RestIssueRepository';
import { GraphqlProjectRepository } from '../../../../../../../adapter/repositories/GraphqlProjectRepository';
import { LocalStorageCacheRepository } from '../../../../../../../adapter/repositories/LocalStorageCacheRepository';
import { LocalStorageRepository } from '../../../../../../../adapter/repositories/LocalStorageRepository';
import { SystemDateRepository } from '../../../../../../../adapter/repositories/SystemDateRepository';
import { findProjectItemRetryingWhileProjectItemsConnectionLagsRecentAddition } from '../../../../../../../adapter/repositories/issue/findProjectItemRetryingWhileProjectItemsConnectionLagsRecentAddition';
import { createGitHubConsoleProjectFieldOperationApplier } from './githubConsoleProjectFieldOperationApplier';
import type { ConsoleOperation } from '../../domain/consoleOperation';
import type { Project } from '../../../../../../../domain/entities/Project';

const liveToken = process.env.GH_TOKEN;
const describeWhenLiveCredentials = liveToken ? describe : describe.skip;
const projectUrl = 'https://github.com/users/HiromiShikata/projects/49';
const projectCode = 'github-project-49';

describeWhenLiveCredentials(
  'GitHubConsoleProjectFieldOperationApplier (live GitHub project)',
  () => {
    const localStorageRepository = new LocalStorageRepository();
    const cachePath = path.join(
      os.tmpdir(),
      `github-console-project-field-operation-applier-${process.pid}`,
    );
    const localStorageCacheRepository = new LocalStorageCacheRepository(
      localStorageRepository,
      cachePath,
    );
    const projectRepository = new GraphqlProjectRepository(
      localStorageRepository,
      liveToken,
    );
    const graphqlProjectItemRepository = new GraphqlProjectItemRepository(
      localStorageRepository,
      liveToken,
    );
    const apiV3CheerioRestIssueRepository = new ApiV3CheerioRestIssueRepository(
      new ApiV3IssueRepository(localStorageRepository, liveToken),
      new RestIssueRepository(localStorageRepository, liveToken),
      graphqlProjectItemRepository,
      localStorageCacheRepository,
      projectRepository,
      new SystemDateRepository(),
      localStorageRepository,
      liveToken,
    );
    const uniqueSuffix = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
    let disposableIssueUrl: string;
    let disposableItemId: string;
    let project: Project;

    beforeAll(async () => {
      const projectId = await projectRepository.findProjectIdByUrl(projectUrl);
      if (projectId === null) throw new Error('Test project 49 was not found');
      const resolvedProject = await projectRepository.getProject(projectId);
      if (resolvedProject === null)
        throw new Error('Test project 49 was not found');
      project = resolvedProject;
      const issueNumber = await apiV3CheerioRestIssueRepository.createNewIssue(
        'HiromiShikata',
        'test-repository',
        `disposable fixture for console field applier live test ${uniqueSuffix}`,
        'Created by the console field applier live integration test. Safe to close.',
        [],
        [],
      );
      disposableIssueUrl = `https://github.com/HiromiShikata/test-repository/issues/${issueNumber}`;
      disposableItemId = await graphqlProjectItemRepository.addIssueToProject(
        project.id,
        disposableIssueUrl,
      );
      await findProjectItemRetryingWhileProjectItemsConnectionLagsRecentAddition(
        graphqlProjectItemRepository,
        project.id,
        disposableItemId,
      );
    });

    afterAll(async () => {
      await graphqlProjectItemRepository.removeItemFromProjectByIssueUrl(
        disposableIssueUrl,
        project.id,
      );
      await apiV3CheerioRestIssueRepository.closeIssueByUrl(
        disposableIssueUrl,
        'not_planned',
      );
      localStorageRepository.remove(cachePath);
    });

    it('writes and reads Status and NextActionDate through the live test project', async () => {
      const locator = {
        locate: async () => ({
          kind: 'found' as const,
          location: {
            url: disposableIssueUrl,
            title: 'disposable fixture',
            labels: [],
            isPullRequest: false,
            updatedAt: new Date(),
          },
        }),
      };
      const applier = createGitHubConsoleProjectFieldOperationApplier({
        projectItemLocator: locator,
        resolveProject: async () => project,
        projectRepository,
        resolveIssueRepository: () => apiV3CheerioRestIssueRepository,
      });
      const initialIssue = await apiV3CheerioRestIssueRepository.get(
        disposableIssueUrl,
        project,
      );
      if (initialIssue === null)
        throw new Error('Disposable issue was not found');
      const statusOption = project.status.statuses.find(
        (option) => option.name !== initialIssue.status,
      );
      if (statusOption === undefined)
        throw new Error('No alternate Status option exists');
      const statusOperation: ConsoleOperation = {
        operationId: `live-status-${uniqueSuffix}`,
        kind: 'Status',
        projectItemId: disposableItemId,
        value: {
          kind: 'Status',
          statusName: statusOption.name,
          commentBody: null,
        },
      };
      try {
        await expect(
          applier.apply(projectCode, statusOperation),
        ).resolves.toEqual({ kind: 'applied' });
        await expect(
          applier.readApplicationState(projectCode, statusOperation),
        ).resolves.toEqual({ kind: 'applied' });
        const appliedIssue = await apiV3CheerioRestIssueRepository.get(
          disposableIssueUrl,
          project,
        );
        expect(appliedIssue?.status).toBe(statusOption.name);
      } finally {
        if (initialIssue.status === null) {
          await apiV3CheerioRestIssueRepository.clearProjectField(
            project,
            project.status.fieldId,
            initialIssue,
          );
        } else {
          const initialStatusOption = project.status.statuses.find(
            (option) => option.name === initialIssue.status,
          );
          expect(initialStatusOption).toBeDefined();
          if (initialStatusOption !== undefined)
            await apiV3CheerioRestIssueRepository.updateStatus(
              project,
              initialIssue,
              initialStatusOption.id,
            );
        }
      }

      const dateOperation: ConsoleOperation = {
        operationId: `live-next-action-date-${uniqueSuffix}`,
        kind: 'NextActionDate',
        projectItemId: disposableItemId,
        value: { kind: 'NextActionDate', nextActionDate: '2099-12-31' },
      };
      try {
        await expect(
          applier.apply(projectCode, dateOperation),
        ).resolves.toEqual({ kind: 'applied' });
        await expect(
          applier.readApplicationState(projectCode, dateOperation),
        ).resolves.toEqual({ kind: 'applied' });
        const appliedIssue = await apiV3CheerioRestIssueRepository.get(
          disposableIssueUrl,
          project,
        );
        expect(appliedIssue?.nextActionDate?.toISOString().slice(0, 10)).toBe(
          '2099-12-31',
        );
      } finally {
        if (initialIssue.nextActionDate === null) {
          expect(project.nextActionDate).not.toBeNull();
          if (project.nextActionDate !== null)
            await apiV3CheerioRestIssueRepository.clearProjectField(
              project,
              project.nextActionDate.fieldId,
              initialIssue,
            );
        } else {
          await apiV3CheerioRestIssueRepository.updateNextActionDate(
            disposableIssueUrl,
            project,
            initialIssue.nextActionDate,
            disposableItemId,
          );
        }
      }
    }, 150000);
  },
);
