import type {
  ConsoleChangeLog,
  ConsoleLogChange,
} from '../domain/consoleChangeLog';
import type { ConsoleProject } from '../domain/consoleProject';
import type { ConsoleProjectItem } from '../domain/consoleProjectItem';
import type { ConsoleStory } from '../domain/consoleStory';
import type { ConsoleStoryRecordRepository } from './adapter-interface/consoleStoryRecordRepository';
import type { ConsoleChangeLogRepository } from './adapter-interface/consoleChangeLogRepository';
import type { ConsoleProjectItemRecordRepository } from './adapter-interface/consoleProjectItemRecordRepository';
import type {
  ConsoleProjectItemSource,
  ConsoleProjectItemSourceResult,
} from './adapter-interface/consoleProjectItemSource';
import { consoleChangeLogAppendProjectItemChanges } from './consoleChangeLogAppendProjectItemChanges';

const project = {
  pjcode: 'project',
  name: 'Project',
  githubProjectUrl: 'https://github.com/users/owner/projects/1',
};
const stories: ConsoleStory[] = [];

const projectItem = (
  projectItemId: string,
  title = 'Title',
): ConsoleProjectItem => ({
  projectItemId,
  kind: 'Issue',
  number: Number(projectItemId.split('-')[1]),
  title,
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
});

type AppendFakes = {
  changeLogRepository: ConsoleChangeLogRepository;
  projectItemRecordRepository: ConsoleProjectItemRecordRepository;
  storyRecordRepository: ConsoleStoryRecordRepository;
  projectItemSource: ConsoleProjectItemSource;
  loadedLog?: ConsoleChangeLog<ConsoleLogChange>;
  loadedRecord?: ConsoleProjectItem[];
  loadedStories?: ConsoleStory[];
  sourceResult: ConsoleProjectItemSourceResult;
  savedLogs: ConsoleChangeLog<ConsoleLogChange>[];
  savedStories: Array<{ projectCode: string; stories: ConsoleStory[] }>;
  savedRecords: Array<{
    projectCode: string;
    projectItems: ConsoleProjectItem[];
  }>;
};

const createFakes = (input: {
  loadedLog?: ConsoleChangeLog<ConsoleLogChange>;
  loadedRecord?: ConsoleProjectItem[];
  loadedStories?: ConsoleStory[];
  sourceResult?: ConsoleProjectItemSourceResult;
  loadLog?: () => Promise<ConsoleChangeLog<ConsoleLogChange> | undefined>;
  loadRecord?: () => Promise<ConsoleProjectItem[] | undefined>;
  saveLog?: (log: ConsoleChangeLog<ConsoleLogChange>) => Promise<void>;
  saveStories?: (projectCode: string, stories: ConsoleStory[]) => Promise<void>;
  saveRecord?: (
    projectCode: string,
    projectItems: ConsoleProjectItem[],
  ) => Promise<void>;
  readCurrent?: (
    projectCode: string,
  ) => Promise<ConsoleProjectItemSourceResult>;
}): AppendFakes => {
  const savedLogs: ConsoleChangeLog<ConsoleLogChange>[] = [];
  const savedStories: Array<{ projectCode: string; stories: ConsoleStory[] }> =
    [];
  const savedRecords: Array<{
    projectCode: string;
    projectItems: ConsoleProjectItem[];
  }> = [];
  return {
    loadedLog: input.loadedLog,
    loadedRecord: input.loadedRecord,
    loadedStories: input.loadedStories,
    sourceResult: input.sourceResult ?? {
      kind: 'found',
      project,
      stories,
      projectItems: [],
    },
    savedLogs,
    savedStories,
    savedRecords,
    changeLogRepository: {
      load: input.loadLog ?? (async () => input.loadedLog),
      save:
        input.saveLog ??
        (async (log) => {
          savedLogs.push(log);
        }),
    },
    projectItemRecordRepository: {
      load: input.loadRecord ?? (async () => input.loadedRecord),
      save:
        input.saveRecord ??
        (async (projectCode, projectItems) => {
          savedRecords.push({ projectCode, projectItems });
        }),
    },
    storyRecordRepository: {
      load: async () => input.loadedStories,
      save:
        input.saveStories ??
        (async (projectCode, currentStories) => {
          savedStories.push({ projectCode, stories: currentStories });
        }),
    },
    projectItemSource: {
      readCurrent:
        input.readCurrent ??
        (async () =>
          input.sourceResult ?? {
            kind: 'found',
            project,
            stories,
            projectItems: [],
          }),
    },
  };
};

describe('consoleChangeLogAppendProjectItemChanges', () => {
  it('serializes concurrent appends through one repository', async () => {
    let storedLog: ConsoleChangeLog<ConsoleLogChange> | undefined;
    let saveCount = 0;
    const dependencies = createFakes({
      sourceResult: {
        kind: 'found',
        project,
        stories,
        projectItems: [projectItem('item-1')],
      },
      loadLog: async () => {
        await new Promise((resolve) => setTimeout(resolve, 5));
        return storedLog;
      },
      saveLog: async (log) => {
        await new Promise((resolve) => setTimeout(resolve, 5));
        saveCount += 1;
        storedLog = log;
      },
    });

    await Promise.all([
      consoleChangeLogAppendProjectItemChanges(dependencies, 5)('project'),
      consoleChangeLogAppendProjectItemChanges(dependencies, 5)('project'),
    ]);

    expect(saveCount).toBe(1);
    expect(storedLog?.entries.map((entry) => entry.revision)).toEqual([1, 2]);
    expect(
      new Set(storedLog?.entries.map((entry) => entry.revision)).size,
    ).toBe(2);
  });

  it('creates a log and records every current item on the first run', async () => {
    const currentItems = [projectItem('item-1'), projectItem('item-2')];
    const fakes = createFakes({
      sourceResult: {
        kind: 'found',
        project,
        stories,
        projectItems: currentItems,
      },
    });

    await expect(
      consoleChangeLogAppendProjectItemChanges(fakes, 5)('project'),
    ).resolves.toEqual({
      kind: 'appended',
      project,
      stories,
      generatedAt: undefined,
      latestRevision: 3,
      appendedChangeCount: 3,
      projectItems: currentItems,
    });
    expect(fakes.savedLogs).toEqual([
      {
        projectCode: 'project',
        retainedEntryLimit: 5,
        latestRevision: 3,
        entries: [
          { revision: 1, change: { kind: 'upsertProject', project } },
          {
            revision: 2,
            change: { kind: 'upsert', projectItem: currentItems[0] },
          },
          {
            revision: 3,
            change: { kind: 'upsert', projectItem: currentItems[1] },
          },
        ],
      },
    ]);
    expect(fakes.savedRecords).toEqual([
      { projectCode: 'project', projectItems: currentItems },
    ]);
  });

  it('appends item changes before story changes and saves both current records', async () => {
    const currentItems = [projectItem('item-1', 'Changed')];
    const currentStories: ConsoleStory[] = [
      {
        storyOptionId: 'story-1',
        name: 'Story',
        color: 'RED',
        description: 'Description',
        order: 0,
      },
    ];
    const fakes = createFakes({
      loadedLog: {
        projectCode: 'project',
        retainedEntryLimit: 5,
        latestRevision: 7,
        entries: [],
      },
      loadedRecord: [projectItem('item-1')],
      loadedStories: [],
      sourceResult: {
        kind: 'found',
        project,
        stories: currentStories,
        projectItems: currentItems,
      },
    });

    await expect(
      consoleChangeLogAppendProjectItemChanges(fakes, 5)('project'),
    ).resolves.toEqual({
      kind: 'appended',
      project,
      stories: currentStories,
      generatedAt: undefined,
      latestRevision: 10,
      appendedChangeCount: 3,
      projectItems: currentItems,
    });
    expect(fakes.savedLogs[0].entries).toEqual([
      { revision: 8, change: { kind: 'upsertProject', project } },
      {
        revision: 9,
        change: { kind: 'upsert', projectItem: currentItems[0] },
      },
      {
        revision: 10,
        change: { kind: 'upsertStory', story: currentStories[0] },
      },
    ]);
    expect(fakes.savedRecords).toEqual([
      { projectCode: 'project', projectItems: currentItems },
    ]);
    expect(fakes.savedStories).toEqual([
      { projectCode: 'project', stories: currentStories },
    ]);
  });

  it('treats a missing story baseline as empty and records current stories', async () => {
    const currentItems = [projectItem('item-1')];
    const currentStories: ConsoleStory[] = [
      {
        storyOptionId: 'story-1',
        name: 'Story',
        color: 'RED',
        description: 'Description',
        order: 0,
      },
    ];
    const fakes = createFakes({
      loadedLog: {
        projectCode: 'project',
        retainedEntryLimit: 5,
        latestRevision: 0,
        entries: [],
      },
      loadedRecord: currentItems,
      sourceResult: {
        kind: 'found',
        project,
        stories: currentStories,
        projectItems: currentItems,
      },
    });

    await expect(
      consoleChangeLogAppendProjectItemChanges(fakes, 5)('project'),
    ).resolves.toEqual({
      kind: 'appended',
      project,
      stories: currentStories,
      generatedAt: undefined,
      latestRevision: 2,
      appendedChangeCount: 2,
      projectItems: currentItems,
    });
    expect(fakes.savedLogs[0].entries).toEqual([
      {
        revision: 1,
        change: { kind: 'upsertProject', project },
      },
      {
        revision: 2,
        change: { kind: 'upsertStory', story: currentStories[0] },
      },
    ]);
    expect(fakes.savedRecords).toEqual([]);
    expect(fakes.savedStories).toEqual([
      { projectCode: 'project', stories: currentStories },
    ]);
  });

  it('returns unchanged without saving when the recorded state matches', async () => {
    const currentItems = [projectItem('item-1')];
    const log: ConsoleChangeLog<ConsoleLogChange> = {
      projectCode: 'project',
      retainedEntryLimit: 5,
      latestRevision: 4,
      entries: [{ revision: 4, change: { kind: 'upsertProject', project } }],
    };
    const fakes = createFakes({
      loadedLog: log,
      loadedRecord: currentItems,
      loadedStories: stories,
      sourceResult: {
        kind: 'found',
        project,
        stories,
        projectItems: currentItems,
      },
    });

    await expect(
      consoleChangeLogAppendProjectItemChanges(fakes, 5)('project'),
    ).resolves.toEqual({
      kind: 'unchanged',
      project,
      stories,
      generatedAt: undefined,
      latestRevision: 4,
      projectItems: currentItems,
    });
    expect(fakes.savedLogs).toEqual([]);
  });

  it('writes nothing when the latest persisted item change already matches the source', async () => {
    const currentItem = { ...projectItem('item-1'), status: 'Done' as const };
    const fakes = createFakes({
      loadedLog: {
        projectCode: 'project',
        retainedEntryLimit: 5,
        latestRevision: 2,
        entries: [
          { revision: 1, change: { kind: 'upsertProject', project } },
          { revision: 2, change: { kind: 'upsert', projectItem: currentItem } },
        ],
      },
      loadedRecord: [projectItem('item-1')],
      loadedStories: stories,
      sourceResult: {
        kind: 'found',
        project,
        stories,
        projectItems: [currentItem],
      },
    });

    await expect(
      consoleChangeLogAppendProjectItemChanges(fakes, 5)('project'),
    ).resolves.toMatchObject({
      kind: 'unchanged',
      latestRevision: 2,
      projectItems: [currentItem],
    });
    expect(fakes.savedLogs).toEqual([]);
  });

  it('saves both unchanged records without adding a log entry on the second append', async () => {
    const currentItems = [projectItem('item-1')];
    const currentStories: ConsoleStory[] = [
      {
        storyOptionId: 'story-1',
        name: 'Story',
        color: 'RED',
        description: 'Description',
        order: 0,
      },
    ];
    const log: ConsoleChangeLog<ConsoleLogChange> = {
      projectCode: 'project',
      retainedEntryLimit: 5,
      latestRevision: 4,
      entries: [{ revision: 4, change: { kind: 'upsertProject', project } }],
    };
    const fakes = createFakes({
      loadedLog: log,
      loadedRecord: currentItems,
      loadedStories: currentStories,
      sourceResult: {
        kind: 'found',
        project,
        stories: currentStories,
        projectItems: currentItems,
      },
    });

    await expect(
      consoleChangeLogAppendProjectItemChanges(fakes, 5)('project'),
    ).resolves.toEqual({
      kind: 'unchanged',
      project,
      stories: currentStories,
      generatedAt: undefined,
      latestRevision: 4,
      projectItems: currentItems,
    });
    expect(fakes.savedLogs).toEqual([]);
    expect(fakes.savedRecords).toEqual([]);
    expect(fakes.savedStories).toEqual([]);
  });

  it('appends exactly one upsertStory when a current story name changes', async () => {
    const recordedStories: ConsoleStory[] = [
      {
        storyOptionId: 'story-1',
        name: 'Old name',
        color: 'RED',
        description: 'Description',
        order: 0,
      },
    ];
    const currentStories: ConsoleStory[] = [
      {
        storyOptionId: 'story-1',
        name: 'New name',
        color: 'RED',
        description: 'Description',
        order: 0,
      },
    ];
    const fakes = createFakes({
      loadedLog: {
        projectCode: 'project',
        retainedEntryLimit: 5,
        latestRevision: 7,
        entries: [],
      },
      loadedRecord: [],
      loadedStories: recordedStories,
      sourceResult: {
        kind: 'found',
        project,
        stories: currentStories,
        projectItems: [],
      },
    });

    await expect(
      consoleChangeLogAppendProjectItemChanges(fakes, 5)('project'),
    ).resolves.toEqual({
      kind: 'appended',
      project,
      stories: currentStories,
      generatedAt: undefined,
      latestRevision: 9,
      appendedChangeCount: 2,
      projectItems: [],
    });
    expect(fakes.savedLogs[0].entries).toEqual([
      { revision: 8, change: { kind: 'upsertProject', project } },
      {
        revision: 9,
        change: { kind: 'upsertStory', story: currentStories[0] },
      },
    ]);
    expect(fakes.savedRecords).toEqual([]);
  });

  it('records changed, new, and removed items with ordered revisions', async () => {
    const recordedItems = [projectItem('item-1'), projectItem('item-3')];
    const currentItems = [
      projectItem('item-1', 'Changed'),
      projectItem('item-2'),
    ];
    const fakes = createFakes({
      loadedLog: {
        projectCode: 'project',
        retainedEntryLimit: 5,
        latestRevision: 7,
        entries: [],
      },
      loadedRecord: recordedItems,
      sourceResult: {
        kind: 'found',
        project,
        stories,
        projectItems: currentItems,
      },
    });

    await expect(
      consoleChangeLogAppendProjectItemChanges(fakes, 5)('project'),
    ).resolves.toEqual({
      kind: 'appended',
      project,
      stories,
      generatedAt: undefined,
      latestRevision: 11,
      appendedChangeCount: 4,
      projectItems: currentItems,
    });
    expect(fakes.savedLogs[0].entries).toEqual([
      { revision: 8, change: { kind: 'upsertProject', project } },
      { revision: 9, change: { kind: 'upsert', projectItem: currentItems[0] } },
      {
        revision: 10,
        change: { kind: 'upsert', projectItem: currentItems[1] },
      },
      { revision: 11, change: { kind: 'delete', projectItemId: 'item-3' } },
    ]);
  });

  it('saves only the retained newest entries and saves the log before the record', async () => {
    const writes: string[] = [];
    const currentItems = [projectItem('item-1'), projectItem('item-2')];
    const fakes = createFakes({
      loadedLog: {
        projectCode: 'project',
        retainedEntryLimit: 1,
        latestRevision: 3,
        entries: [
          { revision: 3, change: { kind: 'delete', projectItemId: 'old' } },
        ],
      },
      loadedRecord: [],
      sourceResult: {
        kind: 'found',
        project,
        stories,
        projectItems: currentItems,
      },
      saveLog: async (log) => {
        writes.push('log');
        fakes.savedLogs.push(log);
      },
      saveRecord: async (projectCode, projectItems) => {
        writes.push('record');
        fakes.savedRecords.push({ projectCode, projectItems });
      },
    });

    await consoleChangeLogAppendProjectItemChanges(fakes, 1)('project');
    expect(fakes.savedLogs[0].entries).toEqual([
      { revision: 6, change: { kind: 'upsert', projectItem: currentItems[1] } },
    ]);
    expect(writes).toEqual(['log', 'record']);
  });

  it('saves a newly created log even when there are no changes', async () => {
    const fakes = createFakes({
      sourceResult: { kind: 'found', project, stories, projectItems: [] },
    });
    await expect(
      consoleChangeLogAppendProjectItemChanges(fakes, 2)('project'),
    ).resolves.toEqual({
      kind: 'appended',
      project,
      stories,
      generatedAt: undefined,
      latestRevision: 1,
      appendedChangeCount: 1,
      projectItems: [],
    });
    expect(fakes.savedLogs).toEqual([
      {
        projectCode: 'project',
        retainedEntryLimit: 2,
        latestRevision: 1,
        entries: [{ revision: 1, change: { kind: 'upsertProject', project } }],
      },
    ]);
    expect(fakes.savedRecords).toEqual([
      { projectCode: 'project', projectItems: [] },
    ]);
  });

  it('saves the record on the first empty append and returns unchanged on the second append', async () => {
    let loadedLog: ConsoleChangeLog<ConsoleLogChange> | undefined;
    let loadedRecord: ConsoleProjectItem[] | undefined;
    const fakes = createFakes({
      loadLog: async () => loadedLog,
      loadRecord: async () => loadedRecord,
      saveLog: async (log) => {
        loadedLog = log;
        fakes.savedLogs.push(log);
      },
      saveRecord: async (projectCode, projectItems) => {
        loadedRecord = projectItems;
        fakes.savedRecords.push({ projectCode, projectItems });
      },
      sourceResult: { kind: 'found', project, stories, projectItems: [] },
    });

    await expect(
      consoleChangeLogAppendProjectItemChanges(fakes, 2)('project'),
    ).resolves.toEqual({
      kind: 'appended',
      project,
      stories,
      generatedAt: undefined,
      latestRevision: 1,
      appendedChangeCount: 1,
      projectItems: [],
    });
    expect(fakes.savedLogs).toHaveLength(1);
    expect(fakes.savedRecords).toEqual([
      { projectCode: 'project', projectItems: [] },
    ]);

    await expect(
      consoleChangeLogAppendProjectItemChanges(fakes, 2)('project'),
    ).resolves.toEqual({
      kind: 'unchanged',
      project,
      stories,
      generatedAt: undefined,
      latestRevision: 1,
      projectItems: [],
    });
    expect(fakes.savedLogs).toHaveLength(1);
    expect(fakes.savedRecords).toHaveLength(1);
  });

  it('returns unknownProject without writing', async () => {
    const fakes = createFakes({ sourceResult: { kind: 'unknownProject' } });
    await expect(
      consoleChangeLogAppendProjectItemChanges(fakes, 2)('project'),
    ).resolves.toEqual({ kind: 'unknownProject' });
    expect(fakes.savedLogs).toEqual([]);
    expect(fakes.savedRecords).toEqual([]);
  });

  it('returns invalidRetainedEntryLimit without writing', async () => {
    const cases = [0, -1, 1.5];
    for (const retainedEntryLimit of cases) {
      const fakes = createFakes({
        sourceResult: { kind: 'found', project, stories, projectItems: [] },
      });
      await expect(
        consoleChangeLogAppendProjectItemChanges(
          fakes,
          retainedEntryLimit,
        )('project'),
      ).resolves.toEqual({ kind: 'invalidRetainedEntryLimit' });
      expect(fakes.savedLogs).toEqual([]);
      expect(fakes.savedRecords).toEqual([]);
    }
  });

  it('returns recordedStateMissing without writing', async () => {
    const fakes = createFakes({
      loadedLog: {
        projectCode: 'project',
        retainedEntryLimit: 2,
        latestRevision: 1,
        entries: [],
      },
      sourceResult: { kind: 'found', project, stories, projectItems: [] },
    });
    await expect(
      consoleChangeLogAppendProjectItemChanges(fakes, 2)('project'),
    ).resolves.toEqual({ kind: 'recordedStateMissing' });
    expect(fakes.savedLogs).toEqual([]);
    expect(fakes.savedRecords).toEqual([]);
  });

  it('propagates source and repository failures without later writes', async () => {
    const failures = [
      {
        name: 'source',
        error: new Error('source'),
        fakes: () =>
          createFakes({
            readCurrent: async () => {
              throw failures[0].error;
            },
          }),
      },
      {
        name: 'log load',
        error: new Error('log load'),
        fakes: () =>
          createFakes({
            sourceResult: { kind: 'found', project, stories, projectItems: [] },
            loadLog: async () => {
              throw failures[1].error;
            },
          }),
      },
      {
        name: 'record load',
        error: new Error('record load'),
        fakes: () =>
          createFakes({
            loadedLog: {
              projectCode: 'project',
              retainedEntryLimit: 2,
              latestRevision: 0,
              entries: [],
            },
            sourceResult: { kind: 'found', project, stories, projectItems: [] },
            loadRecord: async () => {
              throw failures[2].error;
            },
          }),
      },
      {
        name: 'log save',
        error: new Error('log save'),
        fakes: () =>
          createFakes({
            sourceResult: {
              kind: 'found',
              projectItems: [projectItem('item-1')],
            },
            saveLog: async () => {
              throw failures[3].error;
            },
          }),
      },
      {
        name: 'record save',
        error: new Error('record save'),
        fakes: () =>
          createFakes({
            sourceResult: {
              kind: 'found',
              projectItems: [projectItem('item-1')],
            },
            saveRecord: async () => {
              throw failures[4].error;
            },
          }),
      },
    ];
    for (const failure of failures) {
      const fakes = failure.fakes();
      await expect(
        consoleChangeLogAppendProjectItemChanges(fakes, 2)('project'),
      ).rejects.toBe(failure.error);
      expect(fakes.savedRecords).toEqual([]);
    }
  });
});

type RecordedProjectStorage = {
  log?: ConsoleChangeLog<ConsoleLogChange>;
  items?: ConsoleProjectItem[];
  stories?: ConsoleStory[];
  project?: ConsoleProject;
};

const createRecordedProjectDependencies = (input: {
  storage: RecordedProjectStorage;
  source: { current: ConsoleProjectItemSourceResult };
  loadProject?: () => Promise<ConsoleProject | undefined>;
  saveProject?: (projectCode: string, project: ConsoleProject) => Promise<void>;
}) => {
  const { storage, source } = input;
  return {
    changeLogRepository: {
      load: async () => storage.log,
      save: async (log: ConsoleChangeLog<ConsoleLogChange>) => {
        storage.log = log;
      },
    },
    projectItemRecordRepository: {
      load: async () => storage.items,
      save: async (
        _projectCode: string,
        projectItems: ConsoleProjectItem[],
      ) => {
        storage.items = projectItems;
      },
    },
    storyRecordRepository: {
      load: async () => storage.stories,
      save: async (_projectCode: string, currentStories: ConsoleStory[]) => {
        storage.stories = currentStories;
      },
    },
    projectRecordRepository: {
      load: input.loadProject ?? (async () => storage.project),
      save:
        input.saveProject ??
        (async (_projectCode: string, currentProject: ConsoleProject) => {
          storage.project = currentProject;
        }),
    },
    projectItemSource: {
      readCurrent: async () => source.current,
    },
  };
};

const foundSource = (
  currentProject: ConsoleProject,
  projectItems: ConsoleProjectItem[],
): ConsoleProjectItemSourceResult => ({
  kind: 'found',
  project: currentProject,
  stories,
  projectItems,
});

const entryKinds = (storage: RecordedProjectStorage): string[] =>
  storage.log?.entries.map((entry) => entry.change.kind) ?? [];

describe('consoleChangeLogAppendProjectItemChanges with a recorded project', () => {
  it('does not re-emit the project after its upsertProject entry was pruned', async () => {
    const storage: RecordedProjectStorage = {};
    const source = {
      current: foundSource(project, [projectItem('item-1', 'Before')]),
    };
    const run = () =>
      consoleChangeLogAppendProjectItemChanges(
        createRecordedProjectDependencies({ storage, source }),
        2,
      )('project');

    await run();
    expect(entryKinds(storage)).toEqual(['upsertProject', 'upsert']);

    source.current = foundSource(project, [projectItem('item-1', 'After')]);
    await run();
    expect(entryKinds(storage)).toEqual(['upsert', 'upsert']);

    await expect(run()).resolves.toMatchObject({
      kind: 'unchanged',
      latestRevision: 3,
    });
    expect(entryKinds(storage)).toEqual(['upsert', 'upsert']);
    expect(storage.project).toEqual(project);
  });

  it('keeps the recorded project across a restart between appends', async () => {
    const storage: RecordedProjectStorage = {};
    const source = {
      current: foundSource(project, [projectItem('item-1', 'Before')]),
    };
    const run = () =>
      consoleChangeLogAppendProjectItemChanges(
        createRecordedProjectDependencies({ storage, source }),
        2,
      )('project');

    await run();
    source.current = foundSource(project, [projectItem('item-1', 'After')]);
    await run();
    await expect(run()).resolves.toMatchObject({
      kind: 'unchanged',
      latestRevision: 3,
    });

    const renamed = { ...project, name: 'Renamed' };
    source.current = foundSource(renamed, [projectItem('item-1', 'After')]);
    await expect(run()).resolves.toMatchObject({
      kind: 'appended',
      latestRevision: 4,
      appendedChangeCount: 1,
    });
    expect(storage.log?.entries.at(-1)).toEqual({
      revision: 4,
      change: { kind: 'upsertProject', project: renamed },
    });
    expect(storage.project).toEqual(renamed);
  });

  it('falls back to the retained log when the record file is missing', async () => {
    const item = projectItem('item-1');
    const storage: RecordedProjectStorage = {
      log: {
        projectCode: 'project',
        retainedEntryLimit: 2,
        latestRevision: 2,
        entries: [
          { revision: 1, change: { kind: 'upsertProject', project } },
          { revision: 2, change: { kind: 'upsert', projectItem: item } },
        ],
      },
      items: [item],
      stories: [],
    };
    const source = { current: foundSource(project, [item]) };

    await expect(
      consoleChangeLogAppendProjectItemChanges(
        createRecordedProjectDependencies({ storage, source }),
        2,
      )('project'),
    ).resolves.toMatchObject({ kind: 'unchanged', latestRevision: 2 });
    expect(storage.project).toEqual(project);
  });

  it('emits the project once and records it when the record file is missing after pruning', async () => {
    const storage: RecordedProjectStorage = {
      log: {
        projectCode: 'project',
        retainedEntryLimit: 2,
        latestRevision: 3,
        entries: [
          {
            revision: 2,
            change: { kind: 'upsert', projectItem: projectItem('item-1', 'A') },
          },
          {
            revision: 3,
            change: { kind: 'upsert', projectItem: projectItem('item-1', 'B') },
          },
        ],
      },
      items: [projectItem('item-1', 'B')],
      stories: [],
    };
    const source = {
      current: foundSource(project, [projectItem('item-1', 'B')]),
    };
    const run = () =>
      consoleChangeLogAppendProjectItemChanges(
        createRecordedProjectDependencies({ storage, source }),
        2,
      )('project');

    await expect(run()).resolves.toMatchObject({
      kind: 'appended',
      latestRevision: 4,
      appendedChangeCount: 1,
    });
    expect(storage.project).toEqual(project);
    await expect(run()).resolves.toMatchObject({
      kind: 'unchanged',
      latestRevision: 4,
    });
  });

  it('propagates a project record read failure before any write', async () => {
    const error = new Error('project record unreadable');
    const storage: RecordedProjectStorage = {
      log: {
        projectCode: 'project',
        retainedEntryLimit: 2,
        latestRevision: 0,
        entries: [],
      },
      items: [],
      stories: [],
    };
    const logBefore = storage.log;
    const source = { current: foundSource(project, [projectItem('item-1')]) };

    await expect(
      consoleChangeLogAppendProjectItemChanges(
        createRecordedProjectDependencies({
          storage,
          source,
          loadProject: async () => {
            throw error;
          },
        }),
        2,
      )('project'),
    ).rejects.toBe(error);
    expect(storage.log).toBe(logBefore);
    expect(storage.items).toEqual([]);
    expect(storage.project).toBeUndefined();
  });

  it('propagates a project record save failure', async () => {
    const error = new Error('project record save');
    const storage: RecordedProjectStorage = {};
    const source = { current: foundSource(project, []) };

    await expect(
      consoleChangeLogAppendProjectItemChanges(
        createRecordedProjectDependencies({
          storage,
          source,
          saveProject: async () => {
            throw error;
          },
        }),
        2,
      )('project'),
    ).rejects.toBe(error);
  });
});
