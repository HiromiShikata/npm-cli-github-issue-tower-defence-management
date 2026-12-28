import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { mock } from 'jest-mock-extended';
import type { Issue } from '../../../domain/entities/Issue';
import type { Project } from '../../../domain/entities/Project';
import { writeConsoleLists } from './consoleListsWriter';

describe('writeConsoleLists comment update watermark', () => {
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
    const issue = mock<Issue>();
    Object.assign(issue, {
      number: 1,
      title: 'Issue',
      nameWithOwner: 'acme/r',
      url: 'https://github.com/acme/r/issues/1',
      status: 'Awaiting Owner',
      story: null,
      itemId: 'item-1',
      isPr: false,
      isClosed: false,
      createdAt: new Date('2026-12-01T00:00:00Z'),
      updatedAt: new Date('2026-12-27T00:00:00Z'),
      labels: [],
      assignees: [],
      dependedIssueUrls: [],
      nextActionDate: null,
      nextActionHour: null,
      body: '',
      agent: null,
    });
    const project = {
      ...mock<Project>(),
      status: { name: 'Status', fieldId: 'status-field', statuses: [] },
      story: null,
    } as Project;
    writeConsoleLists({
      consoleDataOutputDir: directory,
      pjcode: 'board',
      assigneeLogin: 'owner',
      project,
      issues: [issue],
    });
    const row = JSON.parse(fs.readFileSync(listPath, 'utf8')).items.find(
      (item: { url: string }) => item.url === issue.url,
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
    const project = {
      ...mock<Project>(),
      status: { name: 'Status', fieldId: 'status-field', statuses: [] },
      story: {
        name: 'story',
        fieldId: 'story-field',
        databaseId: 2,
        stories: [
          { id: 's1', name: 'Story Alpha', color: 'BLUE', description: '' },
        ],
        workflowManagementStory: { id: 'wm', name: 'workflow management' },
      },
    } as Project;
    const issue = mock<Issue>();
    Object.assign(issue, {
      number: 2,
      title: 'Issue',
      nameWithOwner: 'acme/r',
      url: 'https://github.com/acme/r/issues/2',
      status: 'Awaiting Owner',
      story: 'Story Alpha',
      storyOptionId: 's1',
      itemId: 'item-2',
      isPr: false,
      isClosed: false,
      createdAt: new Date('2026-12-01T00:00:00Z'),
      updatedAt: new Date('2026-12-27T00:00:00Z'),
      labels: [],
      assignees: [],
      dependedIssueUrls: [],
      nextActionDate: null,
      nextActionHour: null,
      body: '',
      agent: null,
      commentCount: 1,
    });
    writeConsoleLists({
      consoleDataOutputDir: directory,
      pjcode: 'board',
      assigneeLogin: 'owner',
      project,
      issues: [issue],
    });
    const stories = JSON.parse(fs.readFileSync(storiesPath, 'utf8'));
    expect(stories.stories[0].items[0]).toMatchObject({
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
    const project = {
      ...mock<Project>(),
      status: { name: 'Status', fieldId: 'status-field', statuses: [] },
      story: null,
    } as Project;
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
