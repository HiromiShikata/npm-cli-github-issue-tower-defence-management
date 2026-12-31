import { describe, expect, it } from 'vitest';
import type { Project } from '../../../../../domain/Project';
import type { ProjectItem } from '../../../../../domain/ProjectItem';
import type { Story } from '../../../../../domain/Story';
import { createInMemoryClock } from '../../../../../usecase/inMemoryClock';
import { createInMemoryLocalStore } from '../../../../../usecase/inMemoryLocalStore';
import type { PendingOperationDraft } from '../../../../../usecase/pendingOperationCreate';
import { storyTabStoryOperation } from './storyTabStoryOperation';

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

const screenUrl = '/v2/projects/pj-test/stories';
const operationCases: Array<{
  draft: PendingOperationDraft;
  expectedProjectItemId: string | null;
}> = [
  {
    draft: {
      operationId: 'op-story-add',
      projectItemId: item.projectItemId,
      kind: 'StoryAdd',
      value: { storyName: 'New story', color: 'GREEN' },
    },
    expectedProjectItemId: null,
  },
  {
    draft: {
      operationId: 'op-story-rename',
      projectItemId: item.projectItemId,
      kind: 'StoryRename',
      value: { storyOptionId: 'story-a', newName: 'Renamed story' },
    },
    expectedProjectItemId: null,
  },
  {
    draft: {
      operationId: 'op-story-color',
      projectItemId: item.projectItemId,
      kind: 'StoryColor',
      value: { storyOptionId: 'story-a', newColor: 'RED' },
    },
    expectedProjectItemId: null,
  },
  {
    draft: {
      operationId: 'op-story-description',
      projectItemId: item.projectItemId,
      kind: 'StoryDescription',
      value: { storyOptionId: 'story-a', description: 'Description' },
    },
    expectedProjectItemId: null,
  },
  {
    draft: {
      operationId: 'op-story-reorder',
      projectItemId: item.projectItemId,
      kind: 'StoryReorder',
      value: {
        storyOptionId: 'story-a',
        direction: 'down',
        targetStoryOptionId: null,
      },
    },
    expectedProjectItemId: null,
  },
  {
    draft: {
      operationId: 'op-delete-story',
      projectItemId: item.projectItemId,
      kind: 'DeleteStory',
      value: { storyOptionId: 'story-a' },
    },
    expectedProjectItemId: null,
  },
  {
    draft: {
      operationId: 'op-story-sort-by-color',
      projectItemId: item.projectItemId,
      kind: 'StorySortByColor',
      value: {},
    },
    expectedProjectItemId: null,
  },
  {
    draft: {
      operationId: 'op-create-issue',
      projectItemId: item.projectItemId,
      kind: 'CreateIssue',
      value: {
        nameWithOwner: 'example/project',
        title: 'New issue',
        body: 'Issue body',
        storyName: 'A',
        agentOptionId: null,
        referenceUrl: null,
      },
    },
    expectedProjectItemId: null,
  },
  {
    draft: {
      operationId: 'op-story-item-targeted',
      projectItemId: item.projectItemId,
      kind: 'Story',
      value: { storyOptionId: 'story-a' },
    },
    expectedProjectItemId: item.projectItemId,
  },
];

describe('storyTabStoryOperation', () => {
  it('records story operations with project or item targeting as specified by their kind', async () => {
    for (const testCase of operationCases) {
      const localStore = createInMemoryLocalStore();
      const clock = createInMemoryClock();
      await localStore.projectRepository.save(project);
      await localStore.storyRepository.replaceAll(project.pjcode, stories);
      await localStore.projectItemRepository.replaceAll(project.pjcode, [item]);

      const result = await storyTabStoryOperation({ localStore, clock })({
        pjcode: project.pjcode,
        screenUrl,
        draft: testCase.draft,
      });

      expect(result.kind).toBe('created');
      expect(
        await localStore.pendingOperationRepository.listByProject(
          project.pjcode,
        ),
      ).toMatchObject([
        {
          operationId: testCase.draft.operationId,
          projectItemId: testCase.expectedProjectItemId,
          kind: testCase.draft.kind,
          value: testCase.draft.value,
          state: 'Queued',
        },
      ]);
      if (result.kind === 'created') {
        expect(result.screen.snapshot.screenUrl).toBe(screenUrl);
      }
    }
  });
});
