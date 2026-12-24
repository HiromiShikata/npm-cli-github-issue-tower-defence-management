import type { ConsoleProjectItem } from './consoleProjectItem';

describe('ConsoleProjectItem', () => {
  it('accepts and preserves repository, creation, and executive summary values', () => {
    const projectItem: ConsoleProjectItem = {
      projectItemId: 'item-1',
      kind: 'Issue',
      number: 1,
      title: 'Title',
      repositoryNameWithOwner: 'example-owner/example-repository',
      createdAt: '2026-12-24T00:00:00.000Z',
      executiveSummary: 'Task goal: verify the summary',
      status: 'Todo',
      storyOptionId: null,
      agent: null,
      nextActionDate: null,
      nextActionHour: null,
      updatedAt: '2026-12-24T00:00:00Z',
    };

    expect(projectItem).toEqual({
      projectItemId: 'item-1',
      kind: 'Issue',
      number: 1,
      title: 'Title',
      repositoryNameWithOwner: 'example-owner/example-repository',
      createdAt: '2026-12-24T00:00:00.000Z',
      executiveSummary: 'Task goal: verify the summary',
      status: 'Todo',
      storyOptionId: null,
      agent: null,
      nextActionDate: null,
      nextActionHour: null,
      updatedAt: '2026-12-24T00:00:00Z',
    });
  });

  it('accepts a null executive summary', () => {
    const projectItem: ConsoleProjectItem = {
      projectItemId: 'item-1',
      kind: 'Issue',
      number: 1,
      title: 'Title',
      executiveSummary: null,
      status: 'Todo',
      storyOptionId: null,
      agent: null,
      nextActionDate: null,
      nextActionHour: null,
      updatedAt: '2026-12-24T00:00:00Z',
    };

    expect(projectItem.executiveSummary).toBeNull();
  });
});
