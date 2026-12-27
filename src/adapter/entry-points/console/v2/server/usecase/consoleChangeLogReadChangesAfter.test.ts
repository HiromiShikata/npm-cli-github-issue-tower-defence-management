import type {
  ConsoleChangeLog,
  ConsoleLogChange,
} from '../domain/consoleChangeLog';
import type { ConsoleProject } from '../domain/consoleProject';
import type { ConsoleChangeLogAppendDependencies } from './consoleChangeLogAppendProjectItemChanges';
import type { ConsoleChangeLogRepository } from './adapter-interface/consoleChangeLogRepository';
import type { ConsoleProjectItemSourceResult } from './adapter-interface/consoleProjectItemSource';
import { consoleChangeLogReadChangesAfter } from './consoleChangeLogReadChangesAfter';

const project: ConsoleProject = {
  pjcode: 'project',
  name: 'Project',
  githubProjectUrl: 'https://github.com/users/owner/projects/1',
};

const createDependencies = (
  loadedLog: ConsoleChangeLog<ConsoleLogChange> | undefined,
  sourceResult: Awaited<
    ReturnType<
      ConsoleChangeLogAppendDependencies['projectItemSource']['readCurrent']
    >
  >,
): ConsoleChangeLogAppendDependencies => {
  const repository: ConsoleChangeLogRepository = {
    load: async () => loadedLog,
    save: async () => undefined,
  };
  return {
    changeLogRepository: repository,
    projectItemRecordRepository: {
      load: async () => [],
      save: async () => undefined,
    },
    storyRecordRepository: {
      load: async () => [],
      save: async () => undefined,
    },
    projectItemSource: {
      readCurrent: async () => sourceResult,
    },
  };
};

const source: ConsoleProjectItemSourceResult = {
  kind: 'found',
  project,
  stories: [],
  projectItems: [],
};

const log: ConsoleChangeLog<ConsoleLogChange> = {
  projectCode: 'project',
  retainedEntryLimit: 2,
  latestRevision: 5,
  entries: [
    { revision: 4, change: { kind: 'delete', projectItemId: 'item-1' } },
    { revision: 5, change: { kind: 'delete', projectItemId: 'item-2' } },
  ],
};

describe('consoleChangeLogReadChangesAfter', () => {
  it('appends source changes before returning the requested range', async () => {
    const savedLogs: ConsoleChangeLog<ConsoleLogChange>[] = [];
    const readCurrent = jest.fn(async () => source);
    const dependencies = createDependencies(log, source);
    dependencies.projectItemSource.readCurrent = readCurrent;
    dependencies.changeLogRepository.save = async (savedLog) => {
      savedLogs.push(savedLog);
    };

    await expect(
      consoleChangeLogReadChangesAfter(dependencies, 2)('project', 3),
    ).resolves.toEqual({
      kind: 'changes',
      latestRevision: 5,
      entries: [
        { revision: 4, change: log.entries[0].change },
        { revision: 5, change: log.entries[1].change },
      ],
    });
    expect(savedLogs).toHaveLength(1);
    expect(readCurrent).toHaveBeenCalledTimes(1);
  });

  it('returns generatedAt from the source on upToDate and changes results', async () => {
    const generatedAt = '2026-12-25T00:00:00Z';
    const generatedSource = { ...source, generatedAt };
    const dependencies = createDependencies(log, generatedSource);

    await expect(
      consoleChangeLogReadChangesAfter(dependencies, 2)('project', 5),
    ).resolves.toEqual({
      kind: 'upToDate',
      latestRevision: 5,
      generatedAt,
    });
  });

  it('keeps unknown projects and append failures unchanged', async () => {
    const unknownDependencies = createDependencies(undefined, {
      kind: 'unknownProject',
    });
    await expect(
      consoleChangeLogReadChangesAfter(unknownDependencies, 2)('project', 0),
    ).resolves.toEqual({ kind: 'unknownProject' });

    const error = new Error('load failed');
    const failingDependencies = createDependencies(log, source);
    failingDependencies.changeLogRepository.load = async () => {
      throw error;
    };
    await expect(
      consoleChangeLogReadChangesAfter(failingDependencies, 2)('project', 0),
    ).rejects.toBe(error);
  });

  it('serves the stored changes when the project source no longer knows the project', async () => {
    const dependencies = createDependencies(log, { kind: 'unknownProject' });

    await expect(
      consoleChangeLogReadChangesAfter(dependencies, 2)('project', 3),
    ).resolves.toEqual({
      kind: 'changes',
      latestRevision: 5,
      entries: [
        { revision: 4, change: log.entries[0].change },
        { revision: 5, change: log.entries[1].change },
      ],
    });
  });

  it('propagates a source read failure without serving the stored changes', async () => {
    const sourceError = new Error('Missing updatedAt for item item-1');
    const dependencies = createDependencies(log, source);
    dependencies.projectItemSource.readCurrent = async () => {
      throw sourceError;
    };
    const savedLogs: ConsoleChangeLog<ConsoleLogChange>[] = [];
    dependencies.changeLogRepository.save = async (savedLog) => {
      savedLogs.push(savedLog);
    };

    await expect(
      consoleChangeLogReadChangesAfter(dependencies, 2)('project', 3),
    ).rejects.toBe(sourceError);
    expect(savedLogs).toEqual([]);
  });

  it('returns fullResyncRequired unchanged', async () => {
    const dependencies = createDependencies(log, {
      ...source,
      generatedAt: '2026-12-25T00:00:00Z',
    });

    await expect(
      consoleChangeLogReadChangesAfter(dependencies, 2)('project', 99),
    ).resolves.toEqual({
      kind: 'fullResyncRequired',
      latestRevision: 5,
      reason: 'cursorAheadOfLatestRevision',
    });
  });
});
