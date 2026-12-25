import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { Project } from '../../../../../domain/Project';
import type { ProjectItem } from '../../../../../domain/ProjectItem';
import type { StoryTabRow, StoryTabSummary } from '../../domain/storyTabRows';
import { StoryTabList, type StoryTabListProps } from './StoryTabList';

const storyTabPageTestState = vi.hoisted(
  (): {
    capturedProps: StoryTabListProps | null;
    project: Project;
    operationDrafts: Record<string, unknown>[];
  } => ({
    capturedProps: null,
    project: {
      pjcode: 'project-a',
      name: 'Project A',
      githubProjectUrl: 'https://github.com/orgs/acme/projects/7',
    },
    operationDrafts: [],
  }),
);

const getCapturedProps = (): StoryTabListProps | null =>
  storyTabPageTestState.capturedProps;

const renderStoryTabPage = async () => {
  vi.doMock('./StoryTabList', () => ({
    StoryTabList: (props: StoryTabListProps) => {
      storyTabPageTestState.capturedProps = props;
      return null;
    },
  }));
  vi.doMock('../repository/useStoryTabScreen', () => ({
    useStoryTabScreen: () => ({
      kind: 'loaded',
      project: storyTabPageTestState.project,
      stories: [
        {
          storyOptionId: 'story-a',
          name: 'Planning',
          color: 'BLUE',
          description: 'Release planning',
        },
      ],
      items: [],
    }),
  }));
  vi.doMock('../../../../../adapter/repository/dexieLocalStore', () => ({
    dexieOpenLocalStore: async () => ({
      repositories: {},
      close: () => undefined,
    }),
  }));
  vi.doMock('../repository/storyTabStoryOperation', () => ({
    storyTabStoryOperation:
      () =>
      async ({ draft }: { draft: Record<string, unknown> }) => {
        storyTabPageTestState.operationDrafts.push(draft);
        return {
          kind: 'created',
          screen: { stories: [], items: [] },
        };
      },
  }));
  const { StoryTabPage } = await import('../../index');
  vi.stubGlobal('window', { location: { search: '' } });
  vi.stubGlobal('crypto', { randomUUID: () => 'operation-1' });
  renderToStaticMarkup(
    createElement(StoryTabPage, {
      pjcode: 'project-a',
      screenUrl: '/v2/projects/project-a/stories',
    }),
  );
};

const row = (overrides: Partial<StoryTabRow> = {}): StoryTabRow => ({
  storyOptionId: 'story-a',
  name: 'Planning',
  color: 'BLUE',
  description: 'Release planning',
  badgeCount: 1,
  items: [],
  ...overrides,
});

const summary: StoryTabSummary = {
  visibleStoryCount: 2,
  totalStoryCount: 2,
  visibleTaskCount: 1,
  totalTaskCount: 1,
};

const item: ProjectItem = {
  projectItemId: 'item-1',
  kind: 'Issue',
  number: 1,
  title: 'Release checklist',
  status: 'Todo',
  storyOptionId: 'story-a',
  agent: null,
  nextActionDate: null,
  nextActionHour: null,
  updatedAt: new Date('2026-12-24T00:00:00Z'),
  isClosed: false,
  assigneeLogins: [],
  dependedIssueUrls: [],
  statusLabelTargetStatus: null,
  hasStatusLabelMismatch: false,
};

const renderStories = (
  rows: StoryTabRow[] = [row()],
  options: Record<string, unknown> = {},
) =>
  renderToStaticMarkup(
    createElement(StoryTabList, {
      rows,
      summary,
      expandedStoryIds: ['story-a'],
      onToggleStory: () => undefined,
      ...options,
    }),
  );

describe('StoryTabList story-level operations', () => {
  it('renders controls for adding, renaming, recolouring, describing, reordering, deleting, and sorting stories', () => {
    const markup = renderStories(
      [
        row(),
        row({ storyOptionId: 'story-b', name: 'Delivery', color: 'RED' }),
      ],
      { projectNameWithOwner: 'acme/tasks' },
    );

    for (const label of [
      'Add story',
      'Rename',
      'Change color',
      'Edit description',
      'Move up',
      'Move down',
      'Delete story',
      'Sort by color',
      '+ Add task',
    ]) {
      expect(markup, label).toContain(label);
    }
  });

  it('does not render the add-task control when the project has no repository name', async () => {
    storyTabPageTestState.capturedProps = null;
    storyTabPageTestState.project = {
      pjcode: 'project-a',
      name: 'Project A',
      githubProjectUrl: 'https://github.com/orgs/acme/projects/7',
    };

    await renderStoryTabPage();

    const markup = renderStories([row()], { onCreateIssue: undefined });
    expect(markup).not.toContain('+ Add task');
    const capturedProps = getCapturedProps();
    if (capturedProps === null)
      throw new Error('StoryTabList props were not captured');
    expect(capturedProps.onCreateIssue).toBeUndefined();
  });

  it('records one CreateIssue with the project repository name when the add-task form is submitted', async () => {
    storyTabPageTestState.capturedProps = null;
    storyTabPageTestState.operationDrafts = [];
    storyTabPageTestState.project = {
      pjcode: 'project-a',
      name: 'Project A',
      githubProjectUrl: 'https://github.com/orgs/acme/projects/7',
      nameWithOwner: 'acme/tasks',
    };

    await renderStoryTabPage();

    const capturedProps = getCapturedProps();
    if (capturedProps === null || capturedProps.onCreateIssue === undefined)
      throw new Error('StoryTabList add-task handler was not captured');
    await capturedProps.onCreateIssue(
      'Planning',
      'Task title',
      'Task body',
      null,
      null,
    );

    expect(storyTabPageTestState.operationDrafts).toHaveLength(1);
    expect(storyTabPageTestState.operationDrafts[0]).toMatchObject({
      kind: 'CreateIssue',
      value: {
        nameWithOwner: 'acme/tasks',
        storyName: 'Planning',
      },
    });
  });

  it('renders the agent option id and name for every task-row agent option in order', () => {
    const markup = renderStories([row({ items: [item] })], {
      agentOptions: [
        { agentOptionId: 'agent-a', name: 'Agent A' },
        { agentOptionId: 'agent-b', name: 'Agent B' },
      ],
    });

    const first = markup.indexOf('Agent A');
    const second = markup.indexOf('Agent B');
    expect(first).toBeGreaterThanOrEqual(0);
    expect(second).toBeGreaterThan(first);
    expect(markup).toContain('value="agent-a"');
    expect(markup).toContain('value="agent-b"');
  });
});
