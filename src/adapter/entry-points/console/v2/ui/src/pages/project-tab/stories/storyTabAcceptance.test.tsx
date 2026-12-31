/** @vitest-environment jsdom */
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Project } from '../../../domain/Project';
import type { ProjectItem } from '../../../domain/ProjectItem';
import type { Story } from '../../../domain/Story';
import type { StoryTabListProps } from './adapter/presentation/StoryTabList';
import type { StoryTabFilter } from './domain/storyTabRows';

const state = vi.hoisted(() => ({
  projectCode: 'project-a',
  taskResult: 'failed' as 'failed' | 'loaded',
  capturedProps: null as StoryTabListProps | null,
  agentOptions: null as Project['agentOptions'] | null,
  readPreference: vi.fn(),
  writePreference: vi.fn(),
}));

vi.mock('./adapter/presentation/StoryTabList', () => ({
  StoryTabList: (props: StoryTabListProps) => {
    state.capturedProps = props;
    return null;
  },
}));
vi.mock('./adapter/repository/storyTabPreferenceStorage', () => ({
  readStoryTabPreference: state.readPreference,
  writeStoryTabPreference: state.writePreference,
}));
vi.mock('./adapter/repository/useStoryTabScreen', () => ({
  useStoryTabScreen: (pjcode: string) => ({
    kind: 'loaded' as const,
    project: project(pjcode),
    stories: [story(pjcode)],
    items: [item(pjcode)],
  }),
}));
vi.mock('../../../adapter/repository/dexieLocalStore', () => ({
  dexieOpenLocalStore: async () => ({ repositories: {}, close: vi.fn() }),
}));
vi.mock('./adapter/repository/storyTabTaskChange', () => ({
  storyTabTaskChange: () => async () =>
    state.taskResult === 'failed'
      ? { kind: 'failed' as const, message: 'write failed' }
      : {
          kind: 'loaded' as const,
          project: project(state.projectCode),
          stories: [story(state.projectCode)],
          items: [{ ...item(state.projectCode), status: 'Done' }],
        },
}));

const project = (pjcode: string): Project => ({
  pjcode,
  name: pjcode,
  githubProjectUrl: `https://github.com/example/${pjcode}`,
  agentOptions: state.agentOptions ?? [
    { agentOptionId: 'agent-a', name: 'Agent A', color: 'BLUE' },
    { agentOptionId: 'agent-b', name: 'Agent B', color: 'GREEN' },
  ],
});
const story = (pjcode: string): Story => ({
  storyOptionId: `${pjcode}-story`,
  name: `${pjcode} story`,
  color: 'BLUE',
  description: '',
  order: 1,
});
const item = (pjcode: string): ProjectItem => ({
  projectItemId: `${pjcode}-item`,
  kind: 'Issue',
  number: 1,
  title: `${pjcode} item`,
  status: 'Todo',
  storyOptionId: `${pjcode}-story`,
  agent: null,
  nextActionDate: null,
  nextActionHour: null,
  updatedAt: new Date('2026-12-24T00:00:00Z'),
  isClosed: false,
  assigneeLogins: [],
  dependedIssueUrls: [],
  statusLabelTargetStatus: null,
  hasStatusLabelMismatch: false,
});

const renderPage = async (pjcode: string) => {
  const { StoryTabPage } = await import('./index');
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(
      createElement(StoryTabPage, {
        pjcode,
        screenUrl: `/v2/projects/${pjcode}/stories`,
      }),
    );
    await Promise.resolve();
  });
  return { container, root };
};

afterEach(() => {
  document.body.innerHTML = '';
  state.projectCode = 'project-a';
  state.taskResult = 'failed';
  state.capturedProps = null;
  state.agentOptions = null;
  state.readPreference.mockReset();
  state.writePreference.mockReset();
  vi.resetModules();
});

describe('Stories tab acceptance behaviour', () => {
  it('builds the agent select options from the project device store even for an unassigned item', async () => {
    const { root } = await renderPage('project-a');

    expect(state.capturedProps?.agentOptions).toEqual([
      { agentOptionId: 'agent-a', name: 'Agent A', color: 'BLUE' },
      { agentOptionId: 'agent-b', name: 'Agent B', color: 'GREEN' },
    ]);
    root.unmount();
  });

  it.each([
    {
      name: 'two agent options',
      agentOptions: [
        { agentOptionId: 'agent-c', name: 'Agent C', color: 'RED' },
        { agentOptionId: 'agent-d', name: 'Agent D', color: 'YELLOW' },
      ],
    },
    {
      name: 'three agent options',
      agentOptions: [
        { agentOptionId: 'agent-c', name: 'Agent C', color: 'RED' },
        { agentOptionId: 'agent-d', name: 'Agent D', color: 'YELLOW' },
        { agentOptionId: 'agent-e', name: 'Agent E', color: 'GRAY' },
      ],
    },
  ])(
    'lists every project agent option with an id in the Agent select for $name',
    async ({ agentOptions }) => {
      state.agentOptions = agentOptions;
      const { root } = await renderPage('project-a');

      expect(state.capturedProps?.agentOptions).toEqual(agentOptions);
      root.unmount();
    },
  );

  it('restores the displayed task value and exposes the failed local write', async () => {
    const { root } = await renderPage('project-a');
    const props = state.capturedProps;
    if (props === null || props.onTaskChange === undefined)
      throw new Error('StoryTabList task handler was not captured');

    await act(async () => {
      props.onTaskChange?.('project-a-item', {
        field: 'status',
        status: 'Done',
      });
      await Promise.resolve();
      await Promise.resolve();
    });

    const displayedItem = state.capturedProps?.rows[0]?.items[0];
    expect(displayedItem?.status).toBe('Todo');
    expect(state.capturedProps).toMatchObject({ error: 'write failed' });
    root.unmount();
  });

  it('uses only the new project items and stories after pjcode changes', async () => {
    state.taskResult = 'loaded';
    state.projectCode = 'project-a';
    const { root } = await renderPage('project-a');
    const props = state.capturedProps;
    if (props === null || props.onTaskChange === undefined)
      throw new Error('StoryTabList task handler was not captured');

    await act(async () => {
      props.onTaskChange?.('project-a-item', {
        field: 'status',
        status: 'Done',
      });
      await Promise.resolve();
      await Promise.resolve();
    });
    state.projectCode = 'project-b';
    const { StoryTabPage } = await import('./index');
    await act(async () => {
      root.render(
        createElement(StoryTabPage, {
          pjcode: 'project-b',
          screenUrl: '/v2/projects/project-b/stories',
        }),
      );
      await Promise.resolve();
    });

    expect(state.capturedProps?.rows[0]?.name).toBe('project-b story');
    expect(state.capturedProps?.rows[0]?.items[0]?.title).toBe(
      'project-b item',
    );
    root.unmount();
  });

  it('writes status and hide-toggle changes to the device preference', async () => {
    const { root } = await renderPage('project-a');
    const props = state.capturedProps;
    if (props === null || props.onFilterChange === undefined)
      throw new Error('StoryTabList filter handler was not captured');
    const nextFilter: StoryTabFilter = {
      searchQuery: '',
      selectedStatuses: ['Done'],
      hideArchived: false,
      hideTriggered: true,
      hideEmpty: true,
    };

    await act(async () => {
      props.onFilterChange?.(nextFilter);
      await Promise.resolve();
    });

    expect(state.writePreference).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining(nextFilter),
    );
    root.unmount();
  });

  it('restores the device preference while loading the page', async () => {
    state.readPreference.mockReturnValue({
      hideArchived: false,
      hideTriggered: true,
      hideEmpty: true,
      selectedStatuses: ['Done'],
    });
    const { root } = await renderPage('project-a');

    expect(state.readPreference).toHaveBeenCalled();
    expect(state.capturedProps?.filter).toMatchObject({
      hideArchived: false,
      hideTriggered: true,
      hideEmpty: true,
      selectedStatuses: ['Done'],
    });
    root.unmount();
  });
});
