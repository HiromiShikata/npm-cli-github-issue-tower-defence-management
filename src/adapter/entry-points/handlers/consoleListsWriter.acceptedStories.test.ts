import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Issue } from '../../../domain/entities/Issue';
import type { FieldOption, Project } from '../../../domain/entities/Project';
import { readConsoleTabListJson } from './FileSystemConsoleTabsRepository';
import {
  applyAcceptedStoryOptionsToStoredLists,
  clearAcceptedStoryWritePending,
  markAcceptedStoryWritePending,
  writeConsoleLists,
} from './consoleListsWriter';

const option = (
  id: string,
  name: string,
  color: FieldOption['color'],
  description: string,
): FieldOption => ({ id, name, color, description });

const projectWithStories = (stories: FieldOption[]): Project => ({
  id: 'project-id',
  url: 'https://github.com/example/projects/1',
  databaseId: 1,
  name: 'Example',
  status: { name: 'Status', fieldId: 'status-field', statuses: [] },
  nextActionDate: null,
  nextActionHour: null,
  remainingEstimationMinutes: null,
  dependedIssueUrlSeparatedByComma: null,
  completionDate50PercentConfidence: null,
  agent: null,
  story: {
    name: 'Story',
    fieldId: 'story-field',
    databaseId: 1,
    stories,
    workflowManagementStory: { id: 'workflow', name: 'Workflow' },
  },
});

const issue = (story: FieldOption, itemId = 'item-1'): Issue => ({
  nameWithOwner: 'example/repository',
  number: 1,
  title: 'Task',
  state: 'OPEN',
  status: 'Todo by human',
  story: story.name,
  storyOptionId: story.id,
  nextActionDate: null,
  nextActionHour: null,
  estimationMinutes: null,
  dependedIssueUrls: [],
  completionDate50PercentConfidence: null,
  url: 'https://github.com/example/repository/issues/1',
  assignees: ['owner'],
  labels: [],
  org: 'example',
  repo: 'repository',
  body: '',
  itemId,
  isPr: false,
  isInProgress: false,
  isClosed: false,
  createdAt: new Date('2026-01-01T00:00:00.000Z'),
  author: 'owner',
  closingIssueReferenceUrls: [],
  plainCrossRepoIssueReferenceUrls: [],
  agent: null,
  stateReason: null,
});

const isUnknownArray = (value: unknown): value is unknown[] =>
  Array.isArray(value);

const readList = (
  outputDirectory: string,
  tab: string,
): Record<string, unknown> => {
  const list = readConsoleTabListJson(
    path.join(outputDirectory, 'example', tab, 'list.json'),
  );
  if (list === null) throw new Error(`${tab} list is missing`);
  return list;
};

describe('accepted story options are protected from older list builds', () => {
  let outputDirectory: string;
  const originalStories = [
    option('story-one', 'Story One', 'BLUE', 'one'),
    option('story-two', 'Story Two', 'GREEN', 'two'),
  ];
  const acceptedStories = [
    option('story-two', 'Story Two Renamed', 'RED', 'new two'),
    option('story-three', 'Story Three', 'YELLOW', 'three'),
  ];

  beforeEach(() => {
    outputDirectory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'accepted-stories-'),
    );
    expect(
      writeConsoleLists({
        consoleDataOutputDir: outputDirectory,
        pjcode: 'example',
        assigneeLogin: 'owner',
        project: projectWithStories(originalStories),
        issues: originalStories.map((story, index) =>
          issue(story, `item-${index + 1}`),
        ),
        generatedAt: '2026-01-02T00:00:00.000Z',
      }),
    ).toBe(true);
  });

  afterEach(() => fs.rmSync(outputDirectory, { recursive: true, force: true }));

  it('reports an unavailable lock and leaves every stored list unchanged', () => {
    const before = fs.readFileSync(
      path.join(outputDirectory, 'example', 'stories', 'list.json'),
      'utf8',
    );
    const lockPath = path.join(
      outputDirectory,
      'example',
      '.console-list-write.lock',
    );
    fs.writeFileSync(lockPath, 'held by another writer');

    expect(
      applyAcceptedStoryOptionsToStoredLists(
        outputDirectory,
        'example',
        acceptedStories,
        Date.parse('2026-01-03T00:00:00.000Z'),
      ),
    ).toBe('lock-unavailable');
    expect(
      fs.readFileSync(
        path.join(outputDirectory, 'example', 'stories', 'list.json'),
        'utf8',
      ),
    ).toBe(before);
  });

  it('reports missing stories lists without writing any tab', () => {
    const before = fs.readFileSync(
      path.join(outputDirectory, 'example', 'queued', 'list.json'),
      'utf8',
    );
    fs.unlinkSync(
      path.join(outputDirectory, 'example', 'stories', 'list.json'),
    );

    expect(
      applyAcceptedStoryOptionsToStoredLists(
        outputDirectory,
        'example',
        acceptedStories,
        Date.parse('2026-01-03T00:00:00.000Z'),
      ),
    ).toBe('lists-missing');
    expect(
      fs.readFileSync(
        path.join(outputDirectory, 'example', 'queued', 'list.json'),
        'utf8',
      ),
    ).toBe(before);
  });

  it('advances every tab timestamp beyond the newest stored timestamp', () => {
    const future = '2026-01-03T01:00:00.000Z';
    for (const tab of [
      'todo-by-human',
      'workflow-blocker',
      'prs',
      'failed-preparation',
      'queued',
      'stories',
    ]) {
      const filePath = path.join(outputDirectory, 'example', tab, 'list.json');
      const list = readList(outputDirectory, tab);
      fs.writeFileSync(
        filePath,
        JSON.stringify({ ...list, generatedAt: future }),
      );
    }

    expect(
      applyAcceptedStoryOptionsToStoredLists(
        outputDirectory,
        'example',
        acceptedStories,
        Date.parse('2026-01-02T00:00:00.000Z'),
      ),
    ).toBe('stored');
    for (const tab of [
      'todo-by-human',
      'workflow-blocker',
      'prs',
      'failed-preparation',
      'queued',
      'stories',
    ]) {
      expect(
        Date.parse(String(readList(outputDirectory, tab).generatedAt)),
      ).toBeGreaterThan(Date.parse(future));
    }
  });

  it('renames every item carrying the story name in every tab', () => {
    expect(
      applyAcceptedStoryOptionsToStoredLists(
        outputDirectory,
        'example',
        [originalStories[0], option('story-two', 'Renamed', 'GREEN', 'two')],
        Date.parse('2026-01-03T00:00:00.000Z'),
      ),
    ).toBe('stored');
    for (const tab of [
      'todo-by-human',
      'workflow-blocker',
      'prs',
      'failed-preparation',
      'queued',
      'stories',
    ]) {
      const list = readList(outputDirectory, tab);
      const items: unknown[] = isUnknownArray(list.items) ? list.items : [];
      const nested: unknown[] = isUnknownArray(list.stories)
        ? list.stories.flatMap((story: unknown): unknown[] =>
            typeof story === 'object' &&
            story !== null &&
            'items' in story &&
            isUnknownArray(story.items)
              ? story.items
              : [],
          )
        : [];
      for (const item of [...items, ...nested]) {
        if (
          typeof item === 'object' &&
          item !== null &&
          'storyOptionId' in item &&
          item.storyOptionId === 'story-two'
        ) {
          expect(item).toEqual(expect.objectContaining({ story: 'Renamed' }));
        }
      }
    }
  });

  it.each([
    ['refreshing', true],
    ['scheduled', undefined],
  ])(
    'rejects a %s build that read the project before the accepted write',
    (_name, refreshCachedList) => {
      expect(
        applyAcceptedStoryOptionsToStoredLists(
          outputDirectory,
          'example',
          acceptedStories,
          1_000,
        ),
      ).toBe('stored');
      expect(
        writeConsoleLists({
          consoleDataOutputDir: outputDirectory,
          pjcode: 'example',
          assigneeLogin: 'owner',
          project: projectWithStories(originalStories),
          issues: [issue(originalStories[0])],
          generatedAt:
            refreshCachedList === undefined
              ? new Date(2_000).toISOString()
              : new Date(1_500).toISOString(),
          refreshCachedList,
          projectReadStartedAtMs: 999,
        }),
      ).toBe(false);
      expect(readList(outputDirectory, 'stories').storyOrder).toEqual([
        'Story Two Renamed',
        'Story Three',
      ]);
    },
  );

  it('accepts a build that started after the accepted write', () => {
    expect(
      applyAcceptedStoryOptionsToStoredLists(
        outputDirectory,
        'example',
        acceptedStories,
        1_000,
      ),
    ).toBe('stored');
    expect(
      writeConsoleLists({
        consoleDataOutputDir: outputDirectory,
        pjcode: 'example',
        assigneeLogin: 'owner',
        project: projectWithStories(originalStories),
        issues: [issue(originalStories[0])],
        generatedAt: '2026-01-02T00:00:01.000Z',
        projectReadStartedAtMs: 1_001,
      }),
    ).toBe(true);
    expect(readList(outputDirectory, 'stories').storyOrder).toEqual([
      'Story One',
      'Story Two',
    ]);
  });
  it('skips a build that read before a pending accepted write and builds again once the mark is cleared', () => {
    const lockPath = path.join(
      outputDirectory,
      'example',
      '.console-list-write.lock',
    );
    markAcceptedStoryWritePending(lockPath, 1_000);
    const build = () =>
      writeConsoleLists({
        consoleDataOutputDir: outputDirectory,
        pjcode: 'example',
        assigneeLogin: 'owner',
        project: projectWithStories(originalStories),
        issues: [issue(originalStories[0])],
        generatedAt: '2026-01-02T00:00:05.000Z',
        projectReadStartedAtMs: 999,
      });
    expect(build()).toBe(false);
    clearAcceptedStoryWritePending(lockPath, 1_000);
    expect(build()).toBe(true);
  });

  it('skips a build whose project read started before the accepted write even when its generatedAt is later', () => {
    expect(
      applyAcceptedStoryOptionsToStoredLists(
        outputDirectory,
        'example',
        acceptedStories,
        1_000,
      ),
    ).toBe('stored');
    expect(
      writeConsoleLists({
        consoleDataOutputDir: outputDirectory,
        pjcode: 'example',
        assigneeLogin: 'owner',
        project: projectWithStories(originalStories),
        issues: [issue(originalStories[0])],
        generatedAt: '2026-01-02T00:00:05.000Z',
        projectReadStartedAtMs: 999,
      }),
    ).toBe(false);
    expect(readList(outputDirectory, 'stories').storyOrder).toEqual([
      'Story Two Renamed',
      'Story Three',
    ]);
  });
});
