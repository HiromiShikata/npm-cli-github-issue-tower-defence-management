import type {
  ConsoleChangeLog,
  ConsoleLogChange,
} from '../domain/consoleChangeLog';
import type { ConsoleProjectItem } from '../domain/consoleProjectItem';
import type { ConsoleStory } from '../domain/consoleStory';
import type { ConsoleChangeLogAppendDependencies } from './consoleChangeLogAppendProjectItemChanges';
import type { ConsoleChangeLogRepository } from './adapter-interface/consoleChangeLogRepository';
import type { ConsoleProjectItemRecordRepository } from './adapter-interface/consoleProjectItemRecordRepository';
import type { ConsoleProjectItemSource } from './adapter-interface/consoleProjectItemSource';
import { consoleChangeLogReadFullSnapshot } from './consoleChangeLogReadFullSnapshot';

const item: ConsoleProjectItem = {
  projectItemId: 'item-1',
  kind: 'Issue',
  number: 1,
  title: 'Title',
  status: 'Todo',
  storyOptionId: null,
  agent: null,
  nextActionDate: null,
  nextActionHour: null,
  updatedAt: '2026-12-24T00:00:00Z',
  isClosed: false,
  assigneeLogins: [],
  dependedIssueUrls: [],
  statusLabelTargetStatus: null,
  hasStatusLabelMismatch: false,
};

const project = {
  pjcode: 'project',
  name: 'Project',
  githubProjectUrl: 'https://github.com/users/owner/projects/1',
};
const stories: ConsoleStory[] = [
  {
    storyOptionId: 'story-1',
    name: 'Story',
    color: 'RED',
    description: 'Description',
    order: 0,
  },
];

const dependencies = (
  source: ConsoleProjectItemSource,
): ConsoleChangeLogAppendDependencies => {
  const logs: ConsoleChangeLog<ConsoleLogChange>[] = [];
  const changeLogRepository: ConsoleChangeLogRepository = {
    load: async () => undefined,
    save: async (log) => {
      logs.push(log);
    },
  };
  const storyRecordRepository = {
    load: async () => undefined,
    save: async () => undefined,
  };
  const projectItemRecordRepository: ConsoleProjectItemRecordRepository = {
    load: async () => undefined,
    save: async () => undefined,
  };
  return {
    projectItemSource: source,
    storyRecordRepository,
    changeLogRepository,
    projectItemRecordRepository,
  };
};

describe('consoleChangeLogReadFullSnapshot', () => {
  it('returns a snapshot after appending the current item set', async () => {
    const generatedAt = '2026-12-25T00:00:00Z';
    const readCurrent = jest.fn(async () => ({
      kind: 'found' as const,
      project,
      stories,
      projectItems: [item],
      generatedAt,
    }));
    const source: ConsoleProjectItemSource = {
      readCurrent,
    };
    await expect(
      consoleChangeLogReadFullSnapshot(dependencies(source), 3)('project'),
    ).resolves.toEqual({
      kind: 'snapshot',
      latestRevision: 2 + stories.length,
      project,
      stories,
      projectItems: [item],
      generatedAt,
    });
    expect(readCurrent).toHaveBeenCalledTimes(1);
  });

  it('passes through unknownProject and invalidRetainedEntryLimit', async () => {
    const source: ConsoleProjectItemSource = {
      readCurrent: async () => ({
        kind: 'found',
        project,
        stories: [],
        projectItems: [],
      }),
    };
    const cases = [
      {
        retainedEntryLimit: 0,
        expected: { kind: 'invalidRetainedEntryLimit' },
      },
      {
        retainedEntryLimit: 1,
        sourceResult: { kind: 'unknownProject' as const },
        expected: { kind: 'unknownProject' },
      },
    ];
    for (const testCase of cases) {
      const currentSource = testCase.sourceResult
        ? { readCurrent: async () => testCase.sourceResult }
        : source;
      await expect(
        consoleChangeLogReadFullSnapshot(
          dependencies(currentSource),
          testCase.retainedEntryLimit,
        )('project'),
      ).resolves.toEqual(testCase.expected);
    }
  });

  it('propagates a failing source', async () => {
    const error = new Error('source failed');
    const source: ConsoleProjectItemSource = {
      readCurrent: async () => {
        throw error;
      },
    };
    await expect(
      consoleChangeLogReadFullSnapshot(dependencies(source), 2)('project'),
    ).rejects.toBe(error);
  });
});
