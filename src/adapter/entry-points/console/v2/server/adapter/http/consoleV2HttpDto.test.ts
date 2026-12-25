import type { ConsoleProjectItem } from '../../domain/consoleProjectItem';
import type { ConsoleChangeLogEntry } from '../../domain/consoleChangeLog';
import {
  consoleV2ChangeEntryDtoOf,
  consoleV2ChangesBodyOf,
  consoleV2ProjectItemDtoOf,
  consoleV2SnapshotBodyOf,
} from './consoleV2HttpDto';

const projectItem: ConsoleProjectItem & { extra: string } = {
  projectItemId: 'item-1',
  kind: 'Issue',
  number: 7,
  title: 'Example item',
  status: 'Todo',
  storyOptionId: 'story-1',
  agent: 'example-agent',
  nextActionDate: '2026-12-24',
  nextActionHour: 9,
  updatedAt: '2026-12-24T00:00:00.000Z',
  isClosed: false,
  assigneeLogins: [],
  dependedIssueUrls: [],
  statusLabelTargetStatus: null,
  hasStatusLabelMismatch: false,
  extra: 'not transported',
};

describe('consoleV2ProjectItemDtoOf', () => {
  it('maps exactly the public project item fields', () => {
    expect(consoleV2ProjectItemDtoOf(projectItem)).toEqual({
      projectItemId: 'item-1',
      kind: 'Issue',
      number: 7,
      title: 'Example item',
      status: 'Todo',
      storyOptionId: 'story-1',
      agent: 'example-agent',
      nextActionDate: '2026-12-24',
      nextActionHour: 9,
      updatedAt: '2026-12-24T00:00:00.000Z',
      isClosed: false,
      assigneeLogins: [],
      dependedIssueUrls: [],
      statusLabelTargetStatus: null,
      hasStatusLabelMismatch: false,
    });
  });
});

describe('consoleV2ChangeEntryDtoOf', () => {
  it('maps upsert and delete entries without changing their revisions', () => {
    const cases: ConsoleChangeLogEntry[] = [
      { revision: 2, change: { kind: 'upsert', projectItem } },
      { revision: 3, change: { kind: 'delete', projectItemId: 'item-2' } },
      {
        revision: 4,
        change: {
          kind: 'upsertStory',
          story: {
            storyOptionId: 'story-1',
            name: 'Story',
            color: 'RED',
            description: 'Description',
            order: 0,
          },
        },
      },
      {
        revision: 5,
        change: { kind: 'deleteStory', storyOptionId: 'story-2' },
      },
    ];

    expect(cases.map(consoleV2ChangeEntryDtoOf)).toEqual([
      {
        revision: 2,
        change: {
          kind: 'upsert',
          projectItem: consoleV2ProjectItemDtoOf(projectItem),
        },
      },
      { revision: 3, change: { kind: 'delete', projectItemId: 'item-2' } },
      {
        revision: 4,
        change: {
          kind: 'upsertStory',
          story: {
            storyOptionId: 'story-1',
            name: 'Story',
            color: 'RED',
            description: 'Description',
            order: 0,
          },
        },
      },
      {
        revision: 5,
        change: { kind: 'deleteStory', storyOptionId: 'story-2' },
      },
    ]);
  });
});

describe('consoleV2ChangesBodyOf', () => {
  it('maps every valid change log result', () => {
    const cases = [
      {
        input: { kind: 'upToDate' as const, latestRevision: 4 },
        expected: { kind: 'upToDate', latestRevision: 4 },
      },
      {
        input: {
          kind: 'changes' as const,
          latestRevision: 4,
          entries: [
            {
              revision: 4,
              change: { kind: 'delete' as const, projectItemId: 'item-2' },
            },
          ],
        },
        expected: {
          kind: 'changes',
          latestRevision: 4,
          entries: [
            {
              revision: 4,
              change: { kind: 'delete', projectItemId: 'item-2' },
            },
          ],
        },
      },
      {
        input: {
          kind: 'fullResyncRequired' as const,
          latestRevision: 8,
          reason: 'cursorOlderThanRetainedRange' as const,
        },
        expected: {
          kind: 'fullResyncRequired',
          latestRevision: 8,
          reason: 'cursorOlderThanRetainedRange',
        },
      },
    ];

    for (const testCase of cases) {
      expect(consoleV2ChangesBodyOf(testCase.input)).toEqual(testCase.expected);
    }
  });
});

describe('consoleV2SnapshotBodyOf', () => {
  it('maps the revision and project item DTOs', () => {
    expect(
      consoleV2SnapshotBodyOf({
        latestRevision: 5,
        project: {
          pjcode: 'UMINO-1',
          name: 'Project',
          githubProjectUrl: 'https://github.com/users/owner/projects/1',
        },
        stories: [
          {
            storyOptionId: 'story-1',
            name: 'Story',
            color: 'RED',
            description: 'Description',
            order: 0,
          },
        ],
        projectItems: [projectItem],
      }),
    ).toEqual({
      latestRevision: 5,
      project: {
        pjcode: 'UMINO-1',
        name: 'Project',
        githubProjectUrl: 'https://github.com/users/owner/projects/1',
      },
      stories: [
        {
          storyOptionId: 'story-1',
          name: 'Story',
          color: 'RED',
          description: 'Description',
          order: 0,
        },
      ],
      projectItems: [consoleV2ProjectItemDtoOf(projectItem)],
    });
  });
});
