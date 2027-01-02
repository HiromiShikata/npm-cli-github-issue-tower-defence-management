import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Issue } from '../../../domain/entities/Issue';
import type { FieldOption, Project } from '../../../domain/entities/Project';
import { readConsoleTabListJson } from './FileSystemConsoleTabsRepository';
import {
  applyAcceptedStoryOptionsToStoredLists,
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

const issue = (itemId: string, story: FieldOption): Issue => ({
  nameWithOwner: 'example/repository',
  number: Number(itemId.replace('item-', '')),
  title: itemId,
  state: 'OPEN',
  status: 'Todo by human',
  story: story.name,
  storyOptionId: story.id,
  nextActionDate: null,
  nextActionHour: null,
  estimationMinutes: null,
  dependedIssueUrls: [],
  completionDate50PercentConfidence: null,
  url: `https://github.com/example/repository/issues/${itemId}`,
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

const readStories = (outputDirectory: string): Record<string, unknown> => {
  const list = readConsoleTabListJson(
    path.join(outputDirectory, 'example', 'stories', 'list.json'),
  );
  if (list === null) throw new Error('stories list is missing');
  return list;
};

describe('applyAcceptedStoryOptionsToStoredLists', () => {
  let outputDirectory: string;
  const originalStories = [
    option('story-one', 'Story One', 'BLUE', 'old one'),
    option('story-two', 'Story Two', 'GREEN', 'old two'),
    option('story-deleted', 'Story Deleted', 'GRAY', 'remove me'),
  ];
  const acceptedStories = [
    option('story-two', 'Story Two Renamed', 'RED', 'new description'),
    option('story-added', 'Story Added', 'YELLOW', 'added description'),
  ];

  beforeEach(() => {
    outputDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'story-order-'));
    writeConsoleLists({
      consoleDataOutputDir: outputDirectory,
      pjcode: 'example',
      assigneeLogin: 'owner',
      project: projectWithStories(originalStories),
      issues: originalStories.map((story, index) =>
        issue(`item-${index + 1}`, story),
      ),
      generatedAt: '2026-01-02T00:00:00.000Z',
    });
  });

  afterEach(() => {
    fs.rmSync(outputDirectory, { recursive: true, force: true });
  });

  it('updates the stored story order and every accepted story field without reading GitHub', () => {
    expect(
      applyAcceptedStoryOptionsToStoredLists(
        outputDirectory,
        'example',
        acceptedStories,
        Date.parse('2026-01-03T00:00:00.000Z'),
      ),
    ).toBe('stored');

    const stories = readStories(outputDirectory);
    expect(stories.storyOrder).toEqual(['Story Two Renamed', 'Story Added']);
    expect(stories.storyOptions).toEqual([
      {
        id: 'story-two',
        name: 'Story Two Renamed',
        color: 'RED',
        description: 'new description',
      },
      {
        id: 'story-added',
        name: 'Story Added',
        color: 'YELLOW',
        description: 'added description',
      },
    ]);
    expect(stories.storyColors).toEqual({
      'Story Two Renamed': 'RED',
      'Story Added': 'YELLOW',
    });
    expect(stories.stories).toEqual([
      expect.objectContaining({
        storyOptionId: 'story-two',
        storyName: 'Story Two Renamed',
        color: 'RED',
        description: 'new description',
      }),
      expect.objectContaining({
        storyOptionId: 'story-added',
        storyName: 'Story Added',
        color: 'YELLOW',
        description: 'added description',
      }),
    ]);
  });

  it('gives the accepted story write a newer timestamp on every stored tab', () => {
    const writeTime = Date.parse('2026-01-03T00:00:00.000Z');
    expect(
      applyAcceptedStoryOptionsToStoredLists(
        outputDirectory,
        'example',
        acceptedStories,
        writeTime,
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
      const list = readConsoleTabListJson(
        path.join(outputDirectory, 'example', tab, 'list.json'),
      );
      expect(list?.generatedAt).toEqual('2026-01-03T00:00:00.000Z');
    }
  });

  it('does not let an older list build restore the order accepted by the story write', () => {
    expect(
      applyAcceptedStoryOptionsToStoredLists(
        outputDirectory,
        'example',
        acceptedStories,
        Date.parse('2026-01-03T00:00:00.000Z'),
      ),
    ).toBe('stored');

    expect(
      writeConsoleLists({
        consoleDataOutputDir: outputDirectory,
        pjcode: 'example',
        assigneeLogin: 'owner',
        project: projectWithStories(originalStories),
        issues: originalStories.map((story, index) =>
          issue(`item-${index + 1}`, story),
        ),
        generatedAt: '2026-01-02T12:00:00.000Z',
      }),
    ).toBe(false);
    expect(readStories(outputDirectory).storyOrder).toEqual([
      'Story Two Renamed',
      'Story Added',
    ]);
  });
});
