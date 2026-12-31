import { describe, expect, it } from 'vitest';
import type { Project } from '../../../../../domain/Project';
import type { ProjectItem } from '../../../../../domain/ProjectItem';
import type { Story } from '../../../../../domain/Story';
import { createInMemoryClock } from '../../../../../usecase/inMemoryClock';
import { createInMemoryLocalStore } from '../../../../../usecase/inMemoryLocalStore';
import { storyTabTaskChange } from './storyTabTaskChange';

const project: Project = {
  pjcode: 'pj-test',
  name: 'Project',
  githubProjectUrl: 'https://github.com/example/project',
};
const stories: Story[] = [
  {
    storyOptionId: 'story-a',
    name: 'A',
    color: 'BLUE',
    description: '',
    order: 1,
  },
];
const item: ProjectItem = {
  projectItemId: 'item-1',
  kind: 'Issue',
  number: 1,
  title: 'Task',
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

describe('storyTabTaskChange', () => {
  it('records each supported change as the matching pending operation and returns redrawn data', async () => {
    const cases = [
      {
        change: { field: 'status', status: 'In Progress' } as const,
        operation: {
          kind: 'Status',
          value: { statusName: 'In Progress', commentBody: null },
        },
      },
      {
        change: { field: 'storyOptionId', storyOptionId: null } as const,
        operation: {
          kind: 'Story',
          value: { storyOptionId: null },
        },
      },
      {
        change: { field: 'agent', agent: 'agent-a' } as const,
        operation: {
          kind: 'Agent',
          value: { agentOptionId: 'agent-a' },
        },
      },
      {
        change: {
          field: 'nextActionDate',
          nextActionDate: new Date('2026-12-25T00:00:00Z'),
        } as const,
        operation: {
          kind: 'NextActionDate',
          value: { nextActionDate: '2026-12-25' },
        },
      },
      {
        change: { field: 'nextActionHour', nextActionHour: 15 } as const,
        operation: {
          kind: 'NextActionHour',
          value: { nextActionHour: 15 },
        },
      },
      {
        change: {
          field: 'dependedIssueUrls',
          dependedIssueUrls: ['https://example.invalid/1'],
        } as const,
        operation: {
          kind: 'DependedIssue',
          value: {
            dependedIssueUrls: ['https://example.invalid/1'],
            replaceExisting: true,
          },
        },
      },
    ];

    for (const testCase of cases) {
      const localStore = createInMemoryLocalStore();
      const clock = createInMemoryClock();
      await localStore.projectRepository.save(project);
      await localStore.storyRepository.replaceAll(project.pjcode, stories);
      await localStore.projectItemRepository.replaceAll(project.pjcode, [item]);

      const result = await storyTabTaskChange({
        localStore,
        clock,
        createOperationId: () => `op-${testCase.operation.kind}`,
      })({
        pjcode: project.pjcode,
        screenUrl: '/v2/projects/pj-test/stories',
        projectItemId: item.projectItemId,
        change: testCase.change,
      });

      expect(result.kind, testCase.operation.kind).toBe('loaded');
      expect(
        await localStore.pendingOperationRepository.listByProject(
          project.pjcode,
        ),
      ).toMatchObject([
        {
          operationId: `op-${testCase.operation.kind}`,
          projectItemId: item.projectItemId,
          ...testCase.operation,
          state: 'Queued',
        },
      ]);
    }
  });

  it('does not record an operation when clearing the agent without an option id', async () => {
    const localStore = createInMemoryLocalStore();
    await localStore.projectRepository.save(project);
    await localStore.storyRepository.replaceAll(project.pjcode, stories);
    await localStore.projectItemRepository.replaceAll(project.pjcode, [item]);

    const result = await storyTabTaskChange({
      localStore,
      clock: createInMemoryClock(),
      createOperationId: () => 'op-agent-clear',
    })({
      pjcode: project.pjcode,
      screenUrl: '/v2/projects/pj-test/stories',
      projectItemId: item.projectItemId,
      change: { field: 'agent', agent: null },
    });

    expect(result.kind).toBe('loaded');
    expect(
      await localStore.pendingOperationRepository.listByProject(project.pjcode),
    ).toEqual([]);
  });

  it('returns the changed story in the redrawn items', async () => {
    const localStore = createInMemoryLocalStore();
    await localStore.projectRepository.save(project);
    await localStore.storyRepository.replaceAll(project.pjcode, stories);
    await localStore.projectItemRepository.replaceAll(project.pjcode, [item]);

    const result = await storyTabTaskChange({
      localStore,
      clock: createInMemoryClock(),
      createOperationId: () => 'op-story-redraw',
    })({
      pjcode: project.pjcode,
      screenUrl: '/v2/projects/pj-test/stories',
      projectItemId: item.projectItemId,
      change: { field: 'storyOptionId', storyOptionId: 'story-b' },
    });

    expect(result.kind).toBe('loaded');
    if (result.kind === 'loaded') {
      expect(
        result.items.find(
          (projectItem) => projectItem.projectItemId === item.projectItemId,
        ),
      ).toMatchObject({ storyOptionId: 'story-b' });
    }
  });

  it('returns a failed result and does not fabricate an operation when the project is absent', async () => {
    const localStore = createInMemoryLocalStore();
    const result = await storyTabTaskChange({
      localStore,
      clock: createInMemoryClock(),
      createOperationId: () => 'op-missing',
    })({
      pjcode: 'missing',
      screenUrl: '/v2/projects/missing/stories',
      projectItemId: item.projectItemId,
      change: { field: 'status', status: 'Done' },
    });

    expect(result.kind).toBe('failed');
    expect(
      await localStore.pendingOperationRepository.listByProject('missing'),
    ).toEqual([]);
  });
});
