import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Issue } from '../../../domain/entities/Issue';
import type { Project } from '../../../domain/entities/Project';
import { writeConsoleLists } from './consoleListsWriter';

const isJsonRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const isJsonArray = (value: unknown): value is unknown[] =>
  Array.isArray(value);

const readJsonRecord = (filePath: string): Record<string, unknown> => {
  const parsed: unknown = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  if (!isJsonRecord(parsed)) throw new Error('Expected a JSON object');
  return parsed;
};

describe('writeConsoleLists comment update watermark', () => {
  it('holds the write lock while each list is atomically written', () => {
    const directory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'console-writer-lock-'),
    );
    const lockPath = path.join(directory, 'board', '.console-list-write.lock');
    const renameLockStates: boolean[] = [];
    const renameSync = fs.renameSync;
    const renameSpy = jest
      .spyOn(fs, 'renameSync')
      .mockImplementation((source, destination) => {
        renameLockStates.push(fs.existsSync(lockPath));
        return renameSync(source, destination);
      });

    const project: Project = {
      id: 'project-1',
      url: 'https://github.com/acme/projects/1',
      databaseId: 1,
      name: 'Project',
      status: { name: 'Status', fieldId: 'status-field', statuses: [] },
      nextActionDate: null,
      nextActionHour: null,
      story: null,
      remainingEstimationMinutes: null,
      dependedIssueUrlSeparatedByComma: null,
      completionDate50PercentConfidence: null,
      agent: null,
    };

    try {
      writeConsoleLists({
        consoleDataOutputDir: directory,
        pjcode: 'board',
        assigneeLogin: 'owner',
        project,
        issues: [],
      });
    } finally {
      renameSpy.mockRestore();
      expect(fs.existsSync(lockPath)).toBe(false);
      fs.rmSync(directory, { recursive: true, force: true });
    }

    expect(renameLockStates.length).toBeGreaterThan(0);
    expect(renameLockStates.every((lockExists) => lockExists)).toBe(true);
  });

  it('does not move an existing row backward when the daemon has an older issue timestamp', () => {
    const directory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'console-writer-updates-'),
    );
    const listPath = path.join(directory, 'board', 'prs', 'list.json');
    fs.mkdirSync(path.dirname(listPath), { recursive: true });
    fs.writeFileSync(
      listPath,
      JSON.stringify({
        items: [
          {
            url: 'https://github.com/acme/r/issues/1',
            updatedAt: '2026-12-28T00:00:00.000Z',
            commentCount: 4,
          },
        ],
      }),
    );
    const issue: Issue = {
      number: 1,
      title: 'Issue',
      nameWithOwner: 'acme/r',
      state: 'OPEN',
      url: 'https://github.com/acme/r/issues/1',
      status: 'Awaiting Owner',
      story: null,
      itemId: 'item-1',
      isPr: false,
      isInProgress: false,
      isClosed: false,
      createdAt: new Date('2026-12-01T00:00:00Z'),
      updatedAt: new Date('2026-12-27T00:00:00Z'),
      labels: [],
      assignees: ['owner'],
      dependedIssueUrls: [],
      nextActionDate: null,
      nextActionHour: null,
      estimationMinutes: null,
      completionDate50PercentConfidence: null,
      body: '',
      org: 'acme',
      repo: 'r',
      author: 'owner',
      closingIssueReferenceUrls: [],
      plainCrossRepoIssueReferenceUrls: [],
      agent: null,
      stateReason: null,
      commentCount: 0,
      lastCommentId: null,
      lastCommentUpdatedAt: null,
      lastCommentBodies: [],
      statusEnteredAt: null,
    };
    const project: Project = {
      id: 'project-1',
      url: 'https://github.com/acme/projects/1',
      databaseId: 1,
      name: 'Project',
      status: { name: 'Status', fieldId: 'status-field', statuses: [] },
      nextActionDate: null,
      nextActionHour: null,
      story: null,
      remainingEstimationMinutes: null,
      dependedIssueUrlSeparatedByComma: null,
      completionDate50PercentConfidence: null,
      agent: null,
    };
    writeConsoleLists({
      consoleDataOutputDir: directory,
      pjcode: 'board',
      assigneeLogin: 'owner',
      project,
      issues: [issue],
    });
    const items = readJsonRecord(listPath).items;
    if (!isJsonArray(items)) throw new Error('Expected list items');
    const row = items.find(
      (item: unknown) => isJsonRecord(item) && item.url === issue.url,
    );
    expect(row).toMatchObject({
      updatedAt: '2026-12-28T00:00:00.000Z',
      commentCount: 4,
    });
    fs.rmSync(directory, { recursive: true, force: true });
  });

  it('keeps a newer existing updatedAt for a row emitted in stories/list.json', () => {
    const directory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'console-writer-story-updates-'),
    );
    const storiesPath = path.join(directory, 'board', 'stories', 'list.json');
    fs.mkdirSync(path.dirname(storiesPath), { recursive: true });
    fs.writeFileSync(
      storiesPath,
      JSON.stringify({
        pjcode: 'board',
        generatedAt: '2026-12-28T00:00:00Z',
        statusOptions: [],
        agentOptions: [],
        storyOrder: ['Story Alpha'],
        storyColors: {},
        defaultNameWithOwner: null,
        stories: [
          {
            storyName: 'Story Alpha',
            storyOptionId: 's1',
            color: 'BLUE',
            description: '',
            openItemCount: 1,
            storyViewUrl: null,
            items: [
              {
                url: 'https://github.com/acme/r/issues/2',
                updatedAt: '2026-12-28T00:00:00.000Z',
                commentCount: 8,
              },
            ],
          },
        ],
      }),
    );
    const project: Project = {
      id: 'project-1',
      url: 'https://github.com/acme/projects/1',
      databaseId: 1,
      name: 'Project',
      status: { name: 'Status', fieldId: 'status-field', statuses: [] },
      nextActionDate: null,
      nextActionHour: null,
      story: {
        name: 'story',
        fieldId: 'story-field',
        databaseId: 2,
        stories: [
          { id: 's1', name: 'Story Alpha', color: 'BLUE', description: '' },
        ],
        workflowManagementStory: { id: 'wm', name: 'workflow management' },
      },
      remainingEstimationMinutes: null,
      dependedIssueUrlSeparatedByComma: null,
      completionDate50PercentConfidence: null,
      agent: null,
    };
    const issue: Issue = {
      number: 2,
      title: 'Issue',
      nameWithOwner: 'acme/r',
      state: 'OPEN',
      url: 'https://github.com/acme/r/issues/2',
      status: 'Awaiting Owner',
      story: 'Story Alpha',
      storyOptionId: 's1',
      itemId: 'item-2',
      isPr: false,
      isInProgress: false,
      isClosed: false,
      createdAt: new Date('2026-12-01T00:00:00Z'),
      updatedAt: new Date('2026-12-27T00:00:00Z'),
      labels: [],
      assignees: [],
      dependedIssueUrls: [],
      nextActionDate: null,
      nextActionHour: null,
      estimationMinutes: null,
      completionDate50PercentConfidence: null,
      body: '',
      org: 'acme',
      repo: 'r',
      author: 'owner',
      closingIssueReferenceUrls: [],
      plainCrossRepoIssueReferenceUrls: [],
      agent: null,
      stateReason: null,
      commentCount: 1,
      lastCommentId: null,
      lastCommentUpdatedAt: null,
      lastCommentBodies: [],
      statusEnteredAt: null,
    };
    writeConsoleLists({
      consoleDataOutputDir: directory,
      pjcode: 'board',
      assigneeLogin: 'owner',
      project,
      issues: [issue],
    });
    const stories = readJsonRecord(storiesPath).stories;
    if (!isJsonArray(stories) || !isJsonRecord(stories[0])) {
      throw new Error('Expected stories');
    }
    const storyItems = stories[0].items;
    if (!isJsonArray(storyItems)) throw new Error('Expected story items');
    expect(storyItems[0]).toMatchObject({
      url: issue.url,
      updatedAt: '2026-12-28T00:00:00.000Z',
      commentCount: 8,
    });
    fs.rmSync(directory, { recursive: true, force: true });
  });

  it('logs an unreadable list.json with its path and continues', () => {
    const directory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'console-writer-broken-list-'),
    );
    const listPath = path.join(directory, 'board', 'prs', 'list.json');
    fs.mkdirSync(path.dirname(listPath), { recursive: true });
    fs.writeFileSync(listPath, '{not-json');
    const error = jest
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);
    const project: Project = {
      id: 'project-1',
      url: 'https://github.com/acme/projects/1',
      databaseId: 1,
      name: 'Project',
      status: { name: 'Status', fieldId: 'status-field', statuses: [] },
      nextActionDate: null,
      nextActionHour: null,
      story: null,
      remainingEstimationMinutes: null,
      dependedIssueUrlSeparatedByComma: null,
      completionDate50PercentConfidence: null,
      agent: null,
    };
    writeConsoleLists({
      consoleDataOutputDir: directory,
      pjcode: 'board',
      assigneeLogin: 'owner',
      project,
      issues: [],
    });
    expect(error).toHaveBeenCalledWith(
      expect.stringContaining(listPath),
      expect.anything(),
    );
    error.mockRestore();
    fs.rmSync(directory, { recursive: true, force: true });
  });
});
