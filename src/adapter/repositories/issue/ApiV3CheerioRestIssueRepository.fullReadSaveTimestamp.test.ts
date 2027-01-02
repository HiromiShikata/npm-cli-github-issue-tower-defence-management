import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { mock } from 'jest-mock-extended';
import type { DateRepository } from '../../../domain/usecases/adapter-interfaces/DateRepository';
import type { ProjectRepository } from '../../../domain/usecases/adapter-interfaces/ProjectRepository';
import type { Project } from '../../../domain/entities/Project';
import type { Issue } from '../../../domain/entities/Issue';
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
  id: 'PVT_full_read_save',
  url: 'https://github.com/users/example/projects/2',
  databaseId: 2,
  name: 'Full read save',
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
const staleFullFetchAt = '2026-12-31T00:00:00.000Z';
const storageKey = `allIssues-${project.id}`;
const conflictMessage =
  'Cache changed before full-board write; next sync must retry';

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

type Harness = {
  cacheHome: string;
  cache: LocalStorageCacheRepository;
  projectItems: ReturnType<typeof mock<GraphqlProjectItemRepository>>;
  repository: ApiV3CheerioRestIssueRepository;
};

const createHarness = (): Harness => {
  const cacheHome = fs.mkdtempSync(path.join(os.tmpdir(), 'full-read-save-'));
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
    undefined,
    undefined,
    undefined,
    true,
  );
  return { cacheHome, cache, projectItems, repository };
};

const issueFromItem = (harness: Harness, overrides: Partial<Issue>): Issue => ({
  ...harness.repository.convertProjectItemToIssue(item),
  ...overrides,
});

const seedCache = async (
  harness: Harness,
  issues: Issue[],
  lastFullFetchAt: string,
): Promise<void> => {
  await harness.cache.setSingle(storageKey, {
    lastFetchedAt: lastFullFetchAt,
    lastFullFetchAt,
    project,
    issues,
    storyIssueUrlByOptionName: {},
    storyOptions: [],
    itemUpdatedAtByItemId: { [item.id]: item.updatedAt },
  });
};

const readStored = (cacheHome: string): Record<string, unknown> => {
  const raw: unknown = JSON.parse(
    fs.readFileSync(path.join(cacheHome, storageKey, 'latest.json'), 'utf8'),
  );
  if (typeof raw !== 'object' || raw === null) {
    throw new Error('stored cache is not an object');
  }
  const entries: [string, unknown][] = Object.entries(raw);
  return Object.fromEntries(entries);
};

const storedStatusOfFirstIssue = (stored: Record<string, unknown>): unknown => {
  const issues = stored.issues;
  if (!Array.isArray(issues)) throw new Error('stored issues are not an array');
  const first: unknown = issues[0];
  if (typeof first !== 'object' || first === null) {
    throw new Error('stored issue is not an object');
  }
  const entries: [string, unknown][] = Object.entries(first);
  return Object.fromEntries(entries).status;
};

describe('ApiV3CheerioRestIssueRepository full-read save', () => {
  let harness: Harness;

  beforeEach(() => {
    harness = createHarness();
  });

  afterEach(() => {
    fs.rmSync(harness.cacheHome, { recursive: true, force: true });
    jest.restoreAllMocks();
  });

  it('stores the read time when the full read returns the same content, and the next sync does not read the full board again', async () => {
    await seedCache(
      harness,
      [issueFromItem(harness, { title: item.title, updatedAt: new Date(now) })],
      staleFullFetchAt,
    );

    await harness.repository.getAllIssues(project.id);

    expect(harness.projectItems.fetchProjectItems).toHaveBeenCalledTimes(1);
    expect(readStored(harness.cacheHome).lastFullFetchAt).toBe(now);

    await harness.repository.getAllIssues(project.id, { refresh: true });

    expect(harness.projectItems.fetchProjectItems).toHaveBeenCalledTimes(1);
  });

  it('keeps a Status written by another writer during the full read and stores the read time after a retry in the same sync', async () => {
    await seedCache(
      harness,
      [
        issueFromItem(harness, {
          title: 'Previous title',
          updatedAt: new Date(now),
        }),
      ],
      staleFullFetchAt,
    );
    const writeSpy = jest.spyOn(
      harness.repository['projectIssuesCacheRepository'],
      'writeFullBoard',
    );
    writeSpy.mockImplementationOnce(async () => {
      const stored = readStored(harness.cacheHome);
      const issues = stored.issues;
      if (!Array.isArray(issues))
        throw new Error('stored issues are not an array');
      const otherWriterIssues = issues.map((issue: unknown) => ({
        ...(typeof issue === 'object' && issue !== null ? issue : {}),
        status: 'Done',
      }));
      await harness.cache.setSingle(storageKey, {
        ...stored,
        issues: otherWriterIssues,
      });
      throw new Error(conflictMessage);
    });

    await harness.repository.getAllIssues(project.id);

    expect(writeSpy).toHaveBeenCalledTimes(2);
    const stored = readStored(harness.cacheHome);
    expect(storedStatusOfFirstIssue(stored)).toBe('Done');
    expect(stored.lastFullFetchAt).toBe(now);
  });

  it('logs an error after exhausting full-board save attempts and keeps the old read time', async () => {
    await seedCache(
      harness,
      [
        issueFromItem(harness, {
          title: 'Previous title',
          updatedAt: new Date(now),
        }),
      ],
      staleFullFetchAt,
    );
    const writeSpy = jest.spyOn(
      harness.repository['projectIssuesCacheRepository'],
      'writeFullBoard',
    );
    writeSpy.mockImplementation(async () => {
      throw new Error(conflictMessage);
    });
    const errorSpy = jest
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);

    await harness.repository.getAllIssues(project.id);

    expect(writeSpy).toHaveBeenCalledTimes(3);
    expect(errorSpy).toHaveBeenCalledWith(
      `Failed to write full-board cache for board ${project.name} (${project.id}) after 3 attempts; the next sync retries`,
      expect.objectContaining({ message: conflictMessage }),
    );
    expect(readStored(harness.cacheHome).lastFullFetchAt).toBe(
      staleFullFetchAt,
    );
  });

  it.each([
    {
      name: 'the full read fails',
      arrange: () =>
        harness.projectItems.fetchProjectItems.mockRejectedValueOnce(
          new Error('GitHub read failed'),
        ),
      expectedRejection: true,
    },
    {
      name: 'the full read result is inconsistent',
      arrange: () =>
        harness.projectItems.fetchProjectItems.mockResolvedValueOnce({
          issues: [item],
          inconsistencyMessage: 'item count mismatch',
        }),
      expectedRejection: false,
    },
  ])(
    'does not advance the stored read time when $name',
    async ({ arrange, expectedRejection }) => {
      await seedCache(
        harness,
        [
          issueFromItem(harness, {
            title: 'Previous title',
            updatedAt: new Date(now),
          }),
        ],
        staleFullFetchAt,
      );
      arrange();

      const result = harness.repository.getAllIssues(project.id);
      if (expectedRejection) {
        await expect(result).rejects.toThrow('GitHub read failed');
      } else {
        await result;
      }

      expect(readStored(harness.cacheHome).lastFullFetchAt).toBe(
        staleFullFetchAt,
      );
    },
  );

  it('keeps a newer read time written by another writer during an inconsistent full read', async () => {
    const newerReadTime = '2027-01-01T00:00:01.000Z';
    await seedCache(
      harness,
      [
        issueFromItem(harness, {
          title: 'Previous title',
          updatedAt: new Date(now),
        }),
      ],
      staleFullFetchAt,
    );
    harness.projectItems.fetchProjectItems.mockResolvedValue({
      issues: [item],
      inconsistencyMessage: 'item count mismatch',
    });
    const writeSpy = jest.spyOn(
      harness.repository['projectIssuesCacheRepository'],
      'writeFullBoard',
    );
    writeSpy.mockImplementationOnce(async () => {
      const stored = readStored(harness.cacheHome);
      await harness.cache.setSingle(storageKey, {
        ...stored,
        lastFetchedAt: newerReadTime,
        lastFullFetchAt: newerReadTime,
      });
      throw new Error(conflictMessage);
    });

    await harness.repository.getAllIssues(project.id);

    expect(readStored(harness.cacheHome).lastFullFetchAt).toBe(newerReadTime);
  });

  it.each([
    {
      name: 'no stored cache',
      seed: null,
      reason: 'no stored cache',
    },
    {
      name: 'the stored read is one hour old',
      seed: { issues: 'matching', lastFullFetchAt: staleFullFetchAt },
      reason: 'one hour elapsed',
    },
    {
      name: 'a stored issue has no updated time',
      seed: { issues: 'missing-updated-at', lastFullFetchAt: now },
      reason: 'item values missing',
    },
  ])(
    'logs the full-read reason before reading when $name',
    async ({ seed, reason }) => {
      if (seed !== null) {
        const issue =
          seed.issues === 'matching'
            ? issueFromItem(harness, {
                title: item.title,
                updatedAt: new Date(now),
              })
            : issueFromItem(harness, {
                title: item.title,
                updatedAt: undefined,
              });
        await seedCache(harness, [issue], seed.lastFullFetchAt);
      }
      const logSpy = jest
        .spyOn(console, 'log')
        .mockImplementation(() => undefined);

      await harness.repository.getAllIssues(project.id);

      expect(logSpy).toHaveBeenCalledWith(expect.stringContaining(reason));
    },
  );

  it('logs story options changed without board item details before the full read', async () => {
    const previousStory = {
      name: 'Story',
      fieldId: 'story',
      databaseId: 3,
      stories: [
        {
          id: 'story-option-previous',
          name: 'Previous story',
          color: 'BLUE' as const,
          description: '',
        },
      ],
      workflowManagementStory: {
        id: 'workflow-story',
        name: 'Workflow story',
      },
    };
    const currentStory = {
      ...previousStory,
      stories: [
        {
          ...previousStory.stories[0],
          id: 'story-option-current',
          name: 'Current story',
        },
      ],
    };
    const storedProject = { ...project, story: previousStory };
    const currentProject = { ...project, story: currentStory };
    await harness.cache.setSingle(storageKey, {
      lastFetchedAt: now,
      lastFullFetchAt: now,
      project: storedProject,
      issues: [
        issueFromItem(harness, { title: item.title, updatedAt: new Date(now) }),
      ],
      storyIssueUrlByOptionName: {},
      storyOptions: [{ name: 'Previous story', description: '' }],
      itemUpdatedAtByItemId: { [item.id]: item.updatedAt },
    });
    jest
      .spyOn(harness.repository['projectRepository'], 'getProject')
      .mockResolvedValue(currentProject);
    const logSpy = jest
      .spyOn(console, 'log')
      .mockImplementation(() => undefined);

    await harness.repository.getAllIssues(project.id, { refresh: true });

    expect(logSpy).toHaveBeenCalledWith(
      'Full board read started: reason=story options changed',
    );
    expect(logSpy.mock.calls[0]?.[0]).not.toContain(item.title);
    expect(logSpy.mock.calls[0]?.[0]).not.toContain('Todo');
  });

  it('does not save an unchanged incremental read when the cache is fresh', async () => {
    await seedCache(
      harness,
      [issueFromItem(harness, { title: item.title, updatedAt: new Date(now) })],
      now,
    );
    harness.projectItems.fetchProjectItemsLight.mockResolvedValue({
      lightItems: [
        {
          id: item.id,
          updatedAt: item.updatedAt,
          url: item.url,
          number: item.number,
        },
      ],
      inconsistencyMessage: null,
    });
    const writeSpy = jest.spyOn(
      harness.repository['projectIssuesCacheRepository'],
      'writeFullBoard',
    );
    const cachePath = path.join(harness.cacheHome, storageKey, 'latest.json');
    const bytesBefore = fs.readFileSync(cachePath);

    await harness.repository.getAllIssues(project.id, { refresh: true });

    expect(writeSpy).not.toHaveBeenCalled();
    expect(fs.readFileSync(cachePath)).toEqual(bytesBefore);
  });
});
