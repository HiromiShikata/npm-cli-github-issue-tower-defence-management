import { describe, expect, it } from 'vitest';
import {
  findAwaitingWorkspaceStatusOption,
  type Project,
  type ProjectStatusOption,
} from './Project';

const project = (overrides: Partial<Project> = {}): Project => ({
  pjcode: 'project-1',
  name: 'Project',
  githubProjectUrl: 'https://github.com/example/project',
  ...overrides,
});

describe('Project', () => {
  it('accepts projects with and without optional project fields', () => {
    const projectWithoutOptionalFields: Project = project();
    const statusOptions: ProjectStatusOption[] = [
      { name: 'Awaiting Workspace', color: 'BLUE' },
    ];
    const projectWithOptionalFields: Project = project({
      assigneeLogin: 'owner',
      visibleAssigneeLogins: ['owner', 'reviewer'],
      workflowBlockerStoryName: null,
      statusOptions,
    });

    expect(projectWithoutOptionalFields.assigneeLogin).toBeUndefined();
    expect(projectWithOptionalFields).toMatchObject({
      assigneeLogin: 'owner',
      visibleAssigneeLogins: ['owner', 'reviewer'],
      workflowBlockerStoryName: null,
      statusOptions,
    });
  });

  it('finds the first awaiting workspace status option case-insensitively', () => {
    const cases: Array<{
      statusOptions: ProjectStatusOption[] | null;
      expected: ProjectStatusOption | null;
    }> = [
      {
        statusOptions: [{ name: 'Awaiting Workspace', color: 'BLUE' }],
        expected: { name: 'Awaiting Workspace', color: 'BLUE' },
      },
      {
        statusOptions: [{ name: 'awaiting workspace', color: 'GREEN' }],
        expected: { name: 'awaiting workspace', color: 'GREEN' },
      },
      {
        statusOptions: [{ name: 'AWAITING WORKSPACE', color: 'RED' }],
        expected: { name: 'AWAITING WORKSPACE', color: 'RED' },
      },
      {
        statusOptions: [
          { name: 'Awaiting Workspace', color: 'BLUE' },
          { name: 'AWAITING WORKSPACE', color: 'GREEN' },
        ],
        expected: { name: 'Awaiting Workspace', color: 'BLUE' },
      },
      {
        statusOptions: [{ name: 'Awaiting Workspace2', color: 'BLUE' }],
        expected: null,
      },
      { statusOptions: [], expected: null },
      { statusOptions: null, expected: null },
    ];

    for (const testCase of cases) {
      expect(findAwaitingWorkspaceStatusOption(testCase.statusOptions)).toEqual(
        testCase.expected,
      );
    }
  });
});
