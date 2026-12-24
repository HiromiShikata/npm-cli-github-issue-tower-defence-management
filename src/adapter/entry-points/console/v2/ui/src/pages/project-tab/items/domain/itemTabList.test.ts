import { describe, expect, it } from 'vitest';
import type { Project } from '../../../../domain/Project';
import type { ProjectItem } from '../../../../domain/ProjectItem';
import type { Story } from '../../../../domain/Story';
import { buildItemTabList } from './itemTabList';

const now = new Date('2026-12-24T12:00:00.000Z');
const stories: Story[] = [
  {
    storyOptionId: 'story-a',
    name: 'Alpha',
    color: 'BLUE',
    description: '',
    order: 1,
  },
  {
    storyOptionId: 'story-b',
    name: 'Beta',
    color: 'RED',
    description: '',
    order: 2,
  },
];
const project: Project = {
  pjcode: 'project-a',
  name: 'Project A',
  githubProjectUrl: 'https://github.com/example/project-a',
  assigneeLogin: 'owner',
  visibleAssigneeLogins: ['owner'],
  workflowBlockerStoryName: 'Beta',
  statusOptions: [
    { name: 'Todo by human', color: 'BLUE' },
    { name: 'Awaiting Owner', color: 'YELLOW' },
    { name: 'Awaiting Workspace', color: 'GREEN' },
    { name: 'Done', color: 'GRAY' },
  ],
  agentOptions: [
    { name: 'agent-a', color: 'PURPLE' },
    { name: 'agent-b', color: 'ORANGE' },
  ],
};
const item = (overrides: Partial<ProjectItem>): ProjectItem => ({
  projectItemId: 'item-a',
  kind: 'Issue',
  number: 42,
  title: 'Item A',
  status: 'Todo by human',
  storyOptionId: 'story-a',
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
  ...overrides,
});

describe('buildItemTabList', () => {
  it('applies visibility, tab selection, agent filtering, and board ordering', () => {
    const list = buildItemTabList({
      tabName: 'Awaiting Owner',
      project,
      stories,
      items: [
        item({
          projectItemId: 'hidden',
          assigneeLogins: ['other'],
          status: 'Awaiting Owner',
        }),
        item({
          projectItemId: 'second',
          status: 'Awaiting Owner',
          agent: 'agent-b',
          boardPosition: 2,
        }),
        item({
          projectItemId: 'first',
          status: 'Awaiting Owner',
          agent: 'agent-a',
          boardPosition: 1,
        }),
      ],
      now,
      agentFilter: 'agent-a',
    });

    expect(list.groups[0].storyName).toBe('Alpha');
    expect(list.groups[0].rows.map((row) => row.projectItemId)).toEqual([
      'first',
    ]);
    expect(list.agentOptions).toEqual([
      { name: 'agent-a', count: 1 },
      { name: 'agent-b', count: 1 },
    ]);
    expect(list.selectedAgent).toBe('agent-a');
    expect(list.okAndAwaitingWorkspaceColor).toBe('GREEN');
  });

  it.each([
    ['Todo by human', 'Done', 'Todo by human'],
    ['Awaiting Owner', 'Done', 'Awaiting Owner'],
    ['Failed Preparation', 'Preparation', 'Failed Preparation'],
    ['Workflow Blocker', 'Done', 'Todo by human'],
    ['Queued', 'Awaiting Workspace', 'Awaiting Workspace'],
  ] as const)(
    'builds the %s status exclusion rule',
    (tabName, excludedStatus, includedStatus) => {
      const list = buildItemTabList({
        tabName,
        project,
        stories,
        items: [
          item({ projectItemId: 'excluded', status: excludedStatus }),
          item({ projectItemId: 'included', status: includedStatus }),
        ],
        now,
        agentFilter: null,
      });
      expect(
        list.groups
          .flatMap((group) => group.rows)
          .map((row) => row.projectItemId),
      ).toContain('included');
    },
  );

  it('uses null story and unknown colours safely and resets an unmatched agent filter', () => {
    const list = buildItemTabList({
      tabName: 'Todo by human',
      project: { ...project, statusOptions: [] },
      stories,
      items: [
        item({
          storyOptionId: null,
          status: 'Unknown',
          agent: 'not-configured',
        }),
      ],
      now,
      agentFilter: 'missing',
    });
    expect(list.groups[0]).toMatchObject({
      storyOptionId: null,
      storyName: '(No story)',
      storyColor: 'GRAY',
    });
    expect(list.groups[0].rows[0]).toMatchObject({
      statusColor: 'GRAY',
      agent: 'not-configured',
      agentColor: 'GRAY',
    });
    expect(list.selectedAgent).toBeNull();
  });
});
