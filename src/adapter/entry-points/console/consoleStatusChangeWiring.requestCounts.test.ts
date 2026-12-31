import { mock } from 'jest-mock-extended';
import type { Issue } from '../../../domain/entities/Issue';
import type { Project } from '../../../domain/entities/Project';
import type { IssueRepository } from '../../../domain/usecases/adapter-interfaces/IssueRepository';
import type { ProjectIssuesCacheRepository } from '../../repositories/ProjectIssuesCacheRepository';
import { createConsoleListsRebuilder } from './consoleOperationApi';
import { createConsoleStatusChangeWiring } from './consoleStatusChangeWiring';

jest.mock('./consoleOperationApi', () => ({
  createConsoleListsRebuilder: jest.fn(() => jest.fn(async () => undefined)),
}));

test.each([
  { trigger: 'api', changes: 1, rewrites: 1 },
  { trigger: 'api', changes: 5, rewrites: 2 },
  { trigger: 'watch', changes: 1, rewrites: 1 },
  { trigger: 'watch', changes: 5, rewrites: 2 },
] as const)(
  'counts reads and list rewrites for $changes changes through $trigger',
  async ({ trigger, changes, rewrites }) => {
    const project: Project = {
      ...mock<Project>(),
      id: 'project-id',
      databaseId: 1,
      name: 'Acme',
      url: 'https://github.com/orgs/acme/projects/1',
      status: {
        name: 'Status',
        fieldId: 'status-field',
        statuses: [
          {
            id: 'owner',
            name: 'Awaiting Owner',
            color: 'RED',
            description: '',
          },
        ],
      },
    };
    const issues = Array.from({ length: changes }, (_, index): Issue => ({
      ...mock<Issue>(),
      url: `https://github.com/acme/repo/issues/${index + 1}`,
      itemId: `item-${index + 1}`,
      status: 'Awaiting Owner',
      isClosed: false,
    }));
    let cachedIssues: Issue[] =
      trigger === 'api'
        ? issues.map((issue) => ({ ...issue, status: 'Todo by human' }))
        : [];
    const cache = mock<ProjectIssuesCacheRepository>();
    cache.read.mockImplementation(async () => ({
      project,
      issues: cachedIssues,
      lastFetchedAt: '',
      lastFullFetchAt: '',
      storyIssueUrlByOptionName: {},
      storyOptions: [],
      itemUpdatedAtByItemId: {},
    }));
    cache.readProject.mockResolvedValue(project);
    cache.removeIssueByItemId.mockResolvedValue(undefined);
    cache.patchIssueFields.mockResolvedValue(undefined);
    cache.replaceIssue.mockImplementation(async (_projectId, issue) => {
      cachedIssues = [
        ...cachedIssues.filter((cached) => cached.url !== issue.url),
        issue,
      ];
    });
    const repository = mock<IssueRepository>();
    repository.getIssueByUrl.mockImplementation(async (url, options) => {
      options?.onRequest?.();
      return issues.find((issue) => issue.url === url) ?? null;
    });
    const githubFetch = jest.fn(
      async (input: Parameters<typeof fetch>[0]) =>
        new Response(
          JSON.stringify(
            (input instanceof Request ? input.url : input.toString()).includes(
              '/fields?',
            )
              ? [{ id: 42, node_id: 'status-field' }]
              : issues.map((issue) => ({
                  node_id: issue.itemId,
                  content: { html_url: issue.url, state: 'open' },
                  fields: [{ id: 42, value: { name: { raw: issue.status } } }],
                })),
          ),
        ),
    );
    const rebuild = jest.fn(async () => undefined);
    jest.mocked(createConsoleListsRebuilder).mockReturnValueOnce(rebuild);
    const wiring = createConsoleStatusChangeWiring({
      dashboardProjectNames: ['acme'],
      dashboardProjectUrls: { acme: project.url },
      consoleProjectRepositories: { acme: ['acme/repo'] },
      consoleDataOutputDir: '/in-memory-console',
      resolveProject: async () => ({ project }),
      resolveGithubToken: () => 'test-token',
      resolveIssueRepository: () => repository,
      projectIssuesCacheRepositoryResolver: () => cache,
      statusWatchFetch: githubFetch,
      log: jest.fn(),
    });
    if (trigger === 'api')
      expect(
        await wiring.processor.submit(
          issues.map((issue) => issue.url),
          'api',
        ),
      ).toBe(true);
    await wiring.watch.tick();
    expect({
      issueReads: repository.getIssueByUrl.mock.calls.length,
      watchRequests: githubFetch.mock.calls.length,
      listRewrites: rebuild.mock.calls.length,
    }).toEqual({
      issueReads: changes,
      watchRequests: 2,
      listRewrites: rewrites,
    });
    expect(cachedIssues).toEqual(issues);
  },
);
