import type { ConsoleProjectItem } from '../domain/consoleProjectItem';
import {
  consoleProjectItemChangesCompute,
  consoleProjectItemEquals,
} from './consoleProjectItemChangesCompute';

const projectItem: ConsoleProjectItem = {
  projectItemId: 'item-1',
  kind: 'Issue',
  number: 1,
  title: 'Title',
  status: 'Todo',
  storyOptionId: null,
  agent: null,
  nextActionDate: null,
  nextActionHour: null,
  updatedAt: '2026-12-24T00:00:00Z',
  isClosed: false,
  assigneeLogins: [],
  dependedIssueUrls: [],
  statusLabelTargetStatus: null,
  hasStatusLabelMismatch: false,
};

describe('consoleProjectItemEquals', () => {
  it('returns false when any project item field differs', () => {
    const cases: Array<keyof ConsoleProjectItem> = [
      'projectItemId',
      'kind',
      'number',
      'title',
      'status',
      'storyOptionId',
      'agent',
      'nextActionDate',
      'nextActionHour',
      'updatedAt',
      'isClosed',
      'assigneeLogins',
      'dependedIssueUrls',
      'statusLabelTargetStatus',
      'hasStatusLabelMismatch',
      'url',
      'repositoryNameWithOwner',
      'labels',
      'relatedOpenPullRequestUrls',
      'createdAt',
      'executiveSummary',
    ];
    const changedValues: Record<
      keyof ConsoleProjectItem,
      ConsoleProjectItem[keyof ConsoleProjectItem]
    > = {
      projectItemId: 'item-2',
      kind: 'PullRequest',
      number: 2,
      title: 'Changed title',
      status: 'Done',
      storyOptionId: 'story-1',
      agent: 'agent-1',
      nextActionDate: '2026-12-25',
      nextActionHour: 10,
      updatedAt: '2026-12-25T00:00:00Z',
      isClosed: true,
      assigneeLogins: ['agent-2'],
      dependedIssueUrls: ['https://example.test/issue/2'],
      statusLabelTargetStatus: 'Done',
      hasStatusLabelMismatch: true,
      url: 'https://example.test/issue/2',
      repositoryNameWithOwner: 'example/repository',
      labels: ['bug'],
      relatedOpenPullRequestUrls: ['https://example.test/pull/2'],
      createdAt: '2026-12-25T00:00:00Z',
      executiveSummary: 'Changed summary',
    };

    for (const field of cases) {
      expect(
        consoleProjectItemEquals(projectItem, {
          ...projectItem,
          [field]: changedValues[field],
        }),
      ).toBe(false);
    }
  });
});

describe('consoleProjectItemChangesCompute', () => {
  it('returns no changes for identical recorded and current items', () => {
    expect(
      consoleProjectItemChangesCompute([projectItem], [projectItem]),
    ).toEqual([]);
  });

  it('returns current upserts followed by recorded deletions in their source order', () => {
    const changedItem = { ...projectItem, title: 'Changed' };
    const newItem = { ...projectItem, projectItemId: 'item-2', number: 2 };
    const removedItem = { ...projectItem, projectItemId: 'item-3', number: 3 };

    expect(
      consoleProjectItemChangesCompute(
        [projectItem, removedItem],
        [newItem, changedItem],
      ),
    ).toEqual([
      { kind: 'upsert', projectItem: newItem },
      { kind: 'upsert', projectItem: changedItem },
      { kind: 'delete', projectItemId: removedItem.projectItemId },
    ]);
  });
});
