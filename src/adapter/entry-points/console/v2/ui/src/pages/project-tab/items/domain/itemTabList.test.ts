import { describe, expect, it } from 'vitest';
import type { Project } from '../../../../domain/Project';
import type { ProjectItem } from '../../../../domain/ProjectItem';
import type { Story } from '../../../../domain/Story';
import { buildItemTabList, type ItemTabName } from './itemTabList';

const now = new Date('2026-12-24T12:00:00.000Z');
const stories: Story[] = [
  {
    storyOptionId: 'story-alpha',
    name: 'Alpha',
    color: 'BLUE',
    description: '',
    order: 1,
  },
  {
    storyOptionId: 'story-beta',
    name: 'Beta',
    color: 'RED',
    description: '',
    order: 2,
  },
  {
    storyOptionId: 'story-blocker',
    name: 'Workflow Blocker',
    color: 'GREEN',
    description: '',
    order: 3,
  },
];
const project: Project = {
  pjcode: 'project-a',
  name: 'Project A',
  githubProjectUrl: 'https://github.com/example/project-a',
  assigneeLogin: 'owner',
  visibleAssigneeLogins: ['owner'],
  workflowBlockerStoryName: 'Workflow Blocker',
  statusOptions: [
    { name: 'Todo by human', color: 'BLUE' },
    { name: 'Todo', color: 'CYAN' },
    { name: 'Awaiting Owner', color: 'YELLOW' },
    { name: 'Failed Preparation', color: 'RED' },
    { name: 'Preparation', color: 'ORANGE' },
    { name: 'Icebox', color: 'PINK' },
    { name: 'In Tmux by human', color: 'PURPLE' },
    { name: 'Awaiting Workspace', color: 'GREEN' },
    { name: 'Done', color: 'GRAY' },
  ],
  agentOptions: [
    { name: 'agent-a', color: 'PURPLE' },
    { name: 'agent-b', color: 'ORANGE' },
  ],
};
const item = (
  projectItemId: string,
  overrides: Partial<ProjectItem> = {},
): ProjectItem => ({
  projectItemId,
  kind: 'Issue',
  number: 42,
  title: projectItemId,
  status: 'Todo by human',
  storyOptionId: 'story-alpha',
  agent: 'agent-a',
  nextActionDate: null,
  nextActionHour: null,
  updatedAt: now,
  isClosed: false,
  assigneeLogins: ['owner'],
  dependedIssueUrls: [],
  statusLabelTargetStatus: null,
  hasStatusLabelMismatch: false,
  repositoryNameWithOwner: 'example/project-a',
  createdAt: new Date('2026-12-24T10:00:00.000Z'),
  boardPosition: 1,
  ...overrides,
});

const groupIds = (tabName: ItemTabName, items: ProjectItem[]) =>
  buildItemTabList({
    tabName,
    project,
    stories,
    items,
    now,
    agentFilter: null,
  }).groups.map(({ storyOptionId, rows }) => ({
    storyOptionId,
    rowIds: rows.map(({ projectItemId }) => projectItemId),
    statusColors: rows.map(({ statusColor }) => statusColor),
  }));

describe('buildItemTabList', () => {
  it('keeps the input order within each story group', () => {
    const items = [
      item('first-in-input', { boardPosition: 20 }),
      item('second-in-input', { boardPosition: 1 }),
    ];

    expect(
      buildItemTabList({
        tabName: 'Todo by human',
        project,
        stories,
        items,
        now,
        agentFilter: null,
      }).groups[0]?.rows.map(({ projectItemId }) => projectItemId),
    ).toEqual(['first-in-input', 'second-in-input']);
  });

  it.each([
    {
      tabName: 'Todo by human' as const,
      items: [
        item('todo-label', {
          storyOptionId: 'story-beta',
          status: 'In Progress',
          statusLabelTargetStatus: 'Todo',
          boardPosition: 1,
        }),
        item('todo-human', { status: 'Todo by human', boardPosition: 2 }),
        item('todo-status', { status: 'Todo', boardPosition: 3 }),
        item('todo-other-assignee', { assigneeLogins: ['other'] }),
        item('todo-closed', { isClosed: true }),
        item('todo-depended', {
          dependedIssueUrls: ['https://example.test/1'],
        }),
        item('todo-date', { nextActionDate: new Date('2026-12-25T00:00:00Z') }),
        item('todo-hour', { nextActionHour: 18 }),
        item('todo-other-status', { status: 'Done' }),
        item('todo-label-mismatch', {
          status: 'Done',
          hasStatusLabelMismatch: true,
        }),
      ],
      expected: [
        {
          storyOptionId: 'story-alpha',
          rowIds: ['todo-human', 'todo-status'],
          statusColors: ['BLUE', 'CYAN'],
        },
        {
          storyOptionId: 'story-beta',
          rowIds: ['todo-label'],
          statusColors: ['GRAY'],
        },
      ],
    },
    {
      tabName: 'Awaiting Owner' as const,
      items: [
        item('awaiting-second', {
          status: 'Awaiting Owner',
          storyOptionId: 'story-beta',
          boardPosition: 2,
        }),
        item('awaiting-first', { status: 'Awaiting Owner', boardPosition: 1 }),
        item('awaiting-other-assignee', {
          status: 'Awaiting Owner',
          assigneeLogins: ['other'],
        }),
        item('awaiting-closed', { status: 'Awaiting Owner', isClosed: true }),
        item('awaiting-depended', {
          status: 'Awaiting Owner',
          dependedIssueUrls: ['https://example.test/1'],
        }),
        item('awaiting-other-status', { status: 'Todo by human' }),
        item('awaiting-label-mismatch', {
          status: 'Todo by human',
          hasStatusLabelMismatch: true,
        }),
      ],
      expected: [
        {
          storyOptionId: 'story-alpha',
          rowIds: ['awaiting-first'],
          statusColors: ['GRAY'],
        },
        {
          storyOptionId: 'story-beta',
          rowIds: ['awaiting-second'],
          statusColors: ['GRAY'],
        },
      ],
    },
    {
      tabName: 'Failed Preparation' as const,
      items: [
        item('failed-second', {
          status: 'Failed Preparation',
          storyOptionId: 'story-beta',
          boardPosition: 2,
        }),
        item('failed-first', {
          status: 'Failed Preparation',
          boardPosition: 1,
        }),
        item('failed-other-assignee', {
          status: 'Failed Preparation',
          assigneeLogins: ['other'],
        }),
        item('failed-closed', { status: 'Failed Preparation', isClosed: true }),
        item('failed-date', {
          status: 'Failed Preparation',
          nextActionDate: new Date('2026-12-25T00:00:00Z'),
        }),
        item('failed-hour', {
          status: 'Failed Preparation',
          nextActionHour: 18,
        }),
        item('failed-other-status', { status: 'Preparation' }),
        item('failed-label-mismatch', {
          status: 'Preparation',
          hasStatusLabelMismatch: true,
        }),
      ],
      expected: [
        {
          storyOptionId: 'story-alpha',
          rowIds: ['failed-first'],
          statusColors: ['GRAY'],
        },
        {
          storyOptionId: 'story-beta',
          rowIds: ['failed-second'],
          statusColors: ['GRAY'],
        },
      ],
    },
    {
      tabName: 'Workflow Blocker' as const,
      items: [
        item('blocker-second', {
          storyOptionId: 'story-blocker',
          boardPosition: 2,
        }),
        item('blocker-first', {
          storyOptionId: 'story-blocker',
          boardPosition: 1,
        }),
        item('blocker-other-story', { storyOptionId: 'story-alpha' }),
        item('blocker-closed', {
          storyOptionId: 'story-blocker',
          isClosed: true,
        }),
        item('blocker-other-status', {
          storyOptionId: 'story-alpha',
          status: 'Done',
        }),
        item('blocker-label-mismatch', {
          storyOptionId: 'story-alpha',
          hasStatusLabelMismatch: true,
        }),
      ],
      expected: [
        {
          storyOptionId: 'story-blocker',
          rowIds: ['blocker-first', 'blocker-second'],
          statusColors: ['BLUE', 'BLUE'],
        },
      ],
    },
    {
      tabName: 'Queued' as const,
      items: [
        item('queued-preparation', {
          status: 'Preparation',
          storyOptionId: 'story-beta',
          boardPosition: 2,
        }),
        item('queued-workspace', {
          status: 'Awaiting Workspace',
          boardPosition: 1,
        }),
        item('queued-other-assignee', {
          status: 'Preparation',
          assigneeLogins: ['other'],
        }),
        item('queued-closed', { status: 'Preparation', isClosed: true }),
        item('queued-depended', {
          status: 'Preparation',
          dependedIssueUrls: ['https://example.test/1'],
        }),
        item('queued-date', {
          status: 'Preparation',
          nextActionDate: new Date('2026-12-25T00:00:00Z'),
        }),
        item('queued-hour', { status: 'Preparation', nextActionHour: 18 }),
        item('queued-other-status', { status: 'Todo by human' }),
        item('queued-label-mismatch', {
          status: 'Preparation',
          hasStatusLabelMismatch: true,
        }),
        item('queued-other-story', {
          status: 'Done',
          storyOptionId: 'story-alpha',
        }),
      ],
      expected: [
        {
          storyOptionId: 'story-alpha',
          rowIds: ['queued-workspace'],
          statusColors: ['GREEN'],
        },
        {
          storyOptionId: 'story-beta',
          rowIds: ['queued-preparation'],
          statusColors: ['ORANGE'],
        },
      ],
    },
  ])(
    'returns only the exact ordered groups for $tabName',
    ({ tabName, items, expected }) => {
      expect(groupIds(tabName, items)).toEqual(expected);
    },
  );

  it.each([
    'Todo by human',
    'Awaiting Owner',
    'Failed Preparation',
    'Workflow Blocker',
    'Queued',
  ] as const)(
    'does not fall back to unrelated items on an empty %s tab',
    (tabName) => {
      const unrelated = item('unrelated', {
        status: 'Done',
        storyOptionId: 'story-alpha',
        assigneeLogins: ['other'],
      });
      expect(groupIds(tabName, [unrelated])).toEqual([]);
    },
  );

  it('keeps Todo by human status and target-status variants and resets an unmatched agent filter', () => {
    const list = buildItemTabList({
      tabName: 'Todo by human',
      project: { ...project, statusOptions: [] },
      stories,
      items: [
        item('todo-target', {
          status: 'In Progress',
          statusLabelTargetStatus: 'Todo by human',
        }),
      ],
      now,
      agentFilter: 'missing',
    });
    expect(list.groups[0].rows[0]).toMatchObject({
      projectItemId: 'todo-target',
      statusColor: 'GRAY',
      agent: 'agent-a',
      agentColor: 'PURPLE',
    });
    expect(list.selectedAgent).toBeNull();
  });
});
