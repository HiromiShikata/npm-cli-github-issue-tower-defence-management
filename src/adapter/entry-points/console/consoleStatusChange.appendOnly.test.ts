import { mock } from 'jest-mock-extended';
import type { Issue } from '../../../domain/entities/Issue';
import type { Project } from '../../../domain/entities/Project';
import type { DateRepository } from '../../../domain/usecases/adapter-interfaces/DateRepository';
import type { ProjectRepository } from '../../../domain/usecases/adapter-interfaces/ProjectRepository';
import { LocalStorageRepository } from '../../repositories/LocalStorageRepository';
import { LocalStorageCacheRepository } from '../../repositories/LocalStorageCacheRepository';
import { ProjectIssuesCacheRepository } from '../../repositories/ProjectIssuesCacheRepository';
import { ApiV3IssueRepository } from '../../repositories/issue/ApiV3IssueRepository';
import { RestIssueRepository } from '../../repositories/issue/RestIssueRepository';
import { ApiV3CheerioRestIssueRepository } from '../../repositories/issue/ApiV3CheerioRestIssueRepository';
import { GraphqlProjectItemRepository } from '../../repositories/issue/GraphqlProjectItemRepository';
import { createConsoleStatusChangeWiring } from './consoleStatusChangeWiring';

jest.mock('./consoleOperationApi', () => ({
  createConsoleListsRebuilder: jest.fn(() => jest.fn(async () => undefined)),
}));

const issueUrl = 'https://github.com/acme/repo/issues/1';
const setup = () => {
  const project: Project = {
    ...mock<Project>(),
    id: 'project-id',
    url: 'https://github.com/orgs/acme/projects/1',
    status: {
      name: 'Status',
      fieldId: 'status-field',
      statuses: [
        { id: 'owner', name: 'Awaiting Owner', color: 'RED', description: '' },
      ],
    },
  };
  const issue: Issue = {
    ...mock<Issue>(),
    url: issueUrl,
    itemId: 'item-1',
    status: 'Todo by human',
    isClosed: false,
  };
  const cache = mock<ProjectIssuesCacheRepository>();
  cache.read.mockImplementation(async () => ({
    project,
    issues: [issue],
    lastFetchedAt: '',
    lastFullFetchAt: '',
    storyIssueUrlByOptionName: {},
    storyOptions: [],
    itemUpdatedAtByItemId: {},
  }));
  cache.readProject.mockResolvedValue(project);
  cache.replaceIssue.mockResolvedValue(undefined);
  cache.removeIssueByItemId.mockResolvedValue(undefined);
  cache.patchIssueFields.mockResolvedValue(undefined);
  const storage = mock<LocalStorageRepository>();
  const projects = mock<ProjectRepository>();
  projects.getProject.mockResolvedValue(project);
  const repository = new ApiV3CheerioRestIssueRepository(
    mock<ApiV3IssueRepository>(),
    mock<RestIssueRepository>(),
    new GraphqlProjectItemRepository(storage, 'test-token', Date.now),
    mock<LocalStorageCacheRepository>(),
    projects,
    mock<DateRepository>(),
    storage,
    'test-token',
  );
  const fetchDouble = jest.spyOn(globalThis, 'fetch').mockImplementation(
    async () =>
      new Response(
        JSON.stringify({
          data: {
            repository: {
              issue: {
                number: 1,
                title: 'Changed issue',
                state: 'OPEN',
                stateReason: null,
                url: issueUrl,
                body: '',
                createdAt: '2026-01-01T00:00:00Z',
                updatedAt: '2026-01-02T00:00:00Z',
                author: { login: 'alice' },
                labels: { nodes: [] },
                assignees: { nodes: [] },
                repository: { nameWithOwner: 'acme/repo', isArchived: false },
                projectItems: {
                  nodes: [
                    {
                      id: 'item-1',
                      isArchived: false,
                      project: { id: project.id },
                      fieldValues: {
                        nodes: [
                          {
                            name: 'Awaiting Owner',
                            optionId: 'owner',
                            field: { name: 'Status' },
                          },
                        ],
                      },
                    },
                  ],
                },
              },
              pullRequest: null,
            },
          },
        }),
        { headers: { 'content-type': 'application/json' } },
      ),
  );
  const wiring = createConsoleStatusChangeWiring({
    dashboardProjectNames: ['acme'],
    dashboardProjectUrls: { acme: project.url },
    consoleDataOutputDir: '/in-memory-console',
    resolveProject: async () => ({ project }),
    resolveIssueRepository: () => repository,
    projectIssuesCacheRepositoryResolver: () => cache,
    log: jest.fn(),
  });
  return { wiring, cache, fetchDouble, project };
};

beforeEach(() => {
  jest.useFakeTimers({ now: 0 });
});
afterEach(() => {
  jest.restoreAllMocks();
  jest.useRealTimers();
});

test('uses exactly one GitHub request for an API status change including project resolution and cache write', async () => {
  const { wiring, fetchDouble, cache } = setup();
  expect(await wiring.processor.submit([issueUrl], 'api')).toBe(true);
  expect(cache.replaceIssue).toHaveBeenCalledTimes(1);
  expect(
    fetchDouble.mock.calls.map(([input]) =>
      input instanceof Request ? input.url : String(input),
    ),
  ).toEqual(['https://api.github.com/graphql']);
  expect(fetchDouble).toHaveBeenCalledTimes(1);
});

test('defers the cache replacement made by an API status change', async () => {
  const { wiring, cache, project } = setup();
  expect(await wiring.processor.submit([issueUrl], 'api')).toBe(true);
  expect(cache.replaceIssue).toHaveBeenCalledWith(
    project.id,
    expect.objectContaining({ url: issueUrl, status: 'Awaiting Owner' }),
    'deferred',
  );
});

test('defers removal when a status-change read confirms the issue is absent', async () => {
  const { wiring, cache, fetchDouble, project } = setup();
  fetchDouble.mockImplementation(
    async () =>
      new Response(
        JSON.stringify({
          data: { repository: { issue: null, pullRequest: null } },
        }),
      ),
  );
  expect(await wiring.processor.submit([issueUrl], 'api')).toBe(true);
  expect(cache.removeIssueByItemId).toHaveBeenCalledWith(
    project.id,
    'item-1',
    'deferred',
  );
});

test('defers a status patch applied directly by the watcher', async () => {
  const { cache, fetchDouble, project } = setup();
  fetchDouble.mockImplementation(
    async (input) =>
      new Response(
        JSON.stringify(
          (input instanceof Request ? input.url : input.toString()).includes(
            '/fields?',
          )
            ? [{ id: 42, node_id: 'status-field' }]
            : [
                {
                  node_id: 'item-1',
                  content: { html_url: issueUrl, state: 'open' },
                  fields: [
                    { id: 42, value: { name: { raw: 'Awaiting Owner' } } },
                  ],
                },
              ],
        ),
      ),
  );
  const watchWiring = createConsoleStatusChangeWiring({
    dashboardProjectNames: ['acme'],
    consoleDataOutputDir: '/in-memory-console',
    resolveProject: async () => ({ project }),
    resolveGithubToken: () => 'test-token',
    projectIssuesCacheRepositoryResolver: () => cache,
    statusWatchFetch: globalThis.fetch,
    log: jest.fn(),
  });
  await watchWiring.watch.tick();
  expect(cache.patchIssueFields).toHaveBeenCalledWith(
    project.id,
    'item-1',
    { status: 'Awaiting Owner' },
    'deferred',
  );
});
