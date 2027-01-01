import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { mock } from 'jest-mock-extended';
import type { DateRepository } from '../../../domain/usecases/adapter-interfaces/DateRepository';
import type { ProjectRepository } from '../../../domain/usecases/adapter-interfaces/ProjectRepository';
import type { Project } from '../../../domain/entities/Project';
import { LocalStorageCacheRepository } from '../LocalStorageCacheRepository';
import { LocalStorageRepository } from '../LocalStorageRepository';
import type { ApiV3IssueRepository } from './ApiV3IssueRepository';
import type { RestIssueRepository } from './RestIssueRepository';
import type {
  GraphqlProjectItemRepository,
  ProjectItem,
} from './GraphqlProjectItemRepository';
import { ApiV3CheerioRestIssueRepository } from './ApiV3CheerioRestIssueRepository';

const project: Project = {
  id: 'PVT_unchanged_board_sync',
  url: 'https://github.com/users/example/projects/1',
  databaseId: 1,
  name: 'Unchanged board sync',
  status: { name: 'Status', fieldId: 'status', statuses: [] },
  nextActionDate: null,
  nextActionHour: null,
  story: null,
  remainingEstimationMinutes: null,
  dependedIssueUrlSeparatedByComma: null,
  completionDate50PercentConfidence: null,
  agent: null,
};

const now = '2027-01-01T00:00:00.000Z';

const item: ProjectItem = {
  id: 'item-1',
  nameWithOwner: 'example/repo',
  number: 1,
  title: 'Unchanged issue',
  state: 'OPEN',
  url: 'https://github.com/example/repo/issues/1',
  body: '',
  labels: [],
  assignees: [],
  createdAt: now,
  updatedAt: now,
  author: 'example',
  closingIssueReferenceUrls: [],
  plainCrossRepoIssueReferenceUrls: [],
  isRepoArchived: false,
  stateReason: null,
  customFields: [{ name: 'Status', value: 'Todo' }],
};

describe('ApiV3CheerioRestIssueRepository unchanged-board sync', () => {
  test('does not issue a GitHub issue-list call on the second sync of an unchanged board', async () => {
    const cacheHome = fs.mkdtempSync(
      path.join(os.tmpdir(), 'unchanged-board-sync-'),
    );
    try {
      const storage = new LocalStorageRepository();
      const cache = new LocalStorageCacheRepository(storage, cacheHome);
      const projectItems = mock<GraphqlProjectItemRepository>();
      projectItems.fetchProjectItemsLight.mockResolvedValue({
        lightItems: [],
        inconsistencyMessage: null,
      });
      projectItems.fetchProjectItems.mockResolvedValue({
        issues: [item],
        inconsistencyMessage: null,
      });
      const projects = mock<ProjectRepository>();
      projects.getProject.mockResolvedValue(project);
      const dates = mock<DateRepository>();
      dates.now.mockResolvedValue(new Date(now));
      const repository = new ApiV3CheerioRestIssueRepository(
        mock<ApiV3IssueRepository>(),
        mock<RestIssueRepository>(),
        projectItems,
        cache,
        projects,
        dates,
        storage,
        'dummy',
      );
      const previous = {
        lastFetchedAt: now,
        lastFullFetchAt: now,
        project,
        issues: [repository.convertProjectItemToIssue(item)],
        storyIssueUrlByOptionName: {},
        storyOptions: [],
        itemUpdatedAtByItemId: { [item.id]: item.updatedAt },
      };
      await cache.setSingle(`allIssues-${project.id}`, previous);

      await repository.getAllIssues(project.id);
      expect(projectItems.fetchProjectItemsLight).toHaveBeenCalledTimes(1);

      await repository.getAllIssues(project.id, { refresh: true });

      expect(projectItems.fetchProjectItemsLight).toHaveBeenCalledTimes(2);
      expect(projectItems.fetchProjectItems).not.toHaveBeenCalled();
    } finally {
      fs.rmSync(cacheHome, { recursive: true, force: true });
    }
  });
});
