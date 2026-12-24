import { describe, expect, it } from 'vitest';
import {
  type ProjectItem,
  restrictProjectItemsToVisibleAssignees,
} from './ProjectItem';

const projectItem = (overrides: Partial<ProjectItem> = {}): ProjectItem => ({
  projectItemId: 'item-1',
  kind: 'Issue',
  number: 1,
  title: 'Task',
  status: 'Todo by human',
  storyOptionId: null,
  agent: null,
  nextActionDate: null,
  nextActionHour: null,
  updatedAt: new Date('2026-12-24T00:00:00Z'),
  isClosed: false,
  assigneeLogins: ['owner'],
  dependedIssueUrls: [],
  statusLabelTargetStatus: null,
  hasStatusLabelMismatch: false,
  ...overrides,
});

describe('ProjectItem', () => {
  it('accepts optional project item fields', () => {
    const item: ProjectItem = projectItem({
      repositoryNameWithOwner: 'example/project',
      createdAt: new Date('2026-12-23T00:00:00Z'),
      executiveSummary: null,
    });

    expect(item).toMatchObject({
      repositoryNameWithOwner: 'example/project',
      createdAt: new Date('2026-12-23T00:00:00Z'),
      executiveSummary: null,
    });
  });

  it('restricts project items to visible assignees while preserving order', () => {
    const items = [
      projectItem({ projectItemId: 'first', assigneeLogins: ['owner'] }),
      projectItem({
        projectItemId: 'second',
        assigneeLogins: ['reviewer', 'owner'],
      }),
      projectItem({ projectItemId: 'third', assigneeLogins: [] }),
      projectItem({ projectItemId: 'fourth', assigneeLogins: ['other'] }),
    ];
    const cases: Array<{
      visibleAssigneeLogins: string[] | null;
      expectedProjectItemIds: string[];
    }> = [
      {
        visibleAssigneeLogins: null,
        expectedProjectItemIds: ['first', 'second', 'third', 'fourth'],
      },
      {
        visibleAssigneeLogins: [],
        expectedProjectItemIds: ['first', 'second', 'third', 'fourth'],
      },
      {
        visibleAssigneeLogins: ['owner'],
        expectedProjectItemIds: ['first', 'second'],
      },
      {
        visibleAssigneeLogins: ['reviewer', 'owner'],
        expectedProjectItemIds: ['first', 'second'],
      },
      {
        visibleAssigneeLogins: ['missing', 'reviewer'],
        expectedProjectItemIds: ['second'],
      },
      { visibleAssigneeLogins: ['missing'], expectedProjectItemIds: [] },
    ];

    for (const testCase of cases) {
      expect(
        restrictProjectItemsToVisibleAssignees(
          items,
          testCase.visibleAssigneeLogins,
        ).map(({ projectItemId }) => projectItemId),
      ).toEqual(testCase.expectedProjectItemIds);
    }
  });
});
