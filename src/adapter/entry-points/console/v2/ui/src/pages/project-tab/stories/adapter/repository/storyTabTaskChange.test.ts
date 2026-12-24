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
        kind: 'SetStatus',
      },
      {
        change: { field: 'storyOptionId', storyOptionId: null } as const,
        kind: 'SetStory',
      },
      {
        change: { field: 'agent', agent: 'agent-a' } as const,
        kind: 'SetAgent',
      },
      {
        change: {
          field: 'nextActionDate',
          nextActionDate: new Date('2026-12-25T00:00:00Z'),
        } as const,
        kind: 'SetNextActionDate',
      },
      {
        change: { field: 'nextActionHour', nextActionHour: 15 } as const,
        kind: 'SetNextActionDate',
      },
      {
        change: {
          field: 'dependedIssueUrls',
          dependedIssueUrls: ['https://example.invalid/1'],
        } as const,
        kind: 'SetDependedIssueUrl',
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
        createOperationId: () => `op-${testCase.kind}`,
      })({
        pjcode: project.pjcode,
        screenUrl: '/v2/projects/pj-test/stories',
        projectItemId: item.projectItemId,
        change: testCase.change,
      });

      expect(result.kind, testCase.kind).toBe('loaded');
      expect(
        await localStore.pendingOperationRepository.listByProject(
          project.pjcode,
        ),
      ).toMatchObject([
        {
          operationId: `op-${testCase.kind}`,
          projectItemId: item.projectItemId,
          kind: testCase.kind,
          change: testCase.change,
          state: 'Queued',
        },
      ]);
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
