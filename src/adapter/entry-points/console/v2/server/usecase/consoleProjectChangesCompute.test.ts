import type { ConsoleProject } from '../domain/consoleProject';
import { consoleProjectChangesCompute } from './consoleProjectChangesCompute';

const project: ConsoleProject = {
  pjcode: 'project',
  name: 'Project',
  githubProjectUrl: 'https://github.com/users/owner/projects/1',
};

describe('consoleProjectChangesCompute', () => {
  it('creates an upsertProject when no project was recorded', () => {
    expect(consoleProjectChangesCompute(null, project)).toEqual([
      { kind: 'upsertProject', project },
    ]);
  });

  it('creates one upsertProject for every changed project field', () => {
    const cases: Array<
      [keyof ConsoleProject, ConsoleProject[keyof ConsoleProject]]
    > = [
      ['pjcode', 'changed-project'],
      ['name', 'Changed project'],
      ['githubProjectUrl', 'https://github.com/users/owner/projects/2'],
      ['assigneeLogin', 'changed-agent'],
      ['visibleAssigneeLogins', ['changed-agent']],
      ['workflowBlockerStoryName', 'Changed blocker'],
      ['statusOptions', [{ name: 'Done', color: 'green' }]],
      [
        'agentOptions',
        [{ agentOptionId: 'agent-2', name: 'Agent 2', color: 'blue' }],
      ],
      ['nameWithOwner', 'owner/changed'],
      ['maximumPreparingIssuesCount', 3],
    ];

    for (const [field, value] of cases) {
      const currentProject = { ...project, [field]: value };
      expect(consoleProjectChangesCompute(project, currentProject)).toEqual([
        { kind: 'upsertProject', project: currentProject },
      ]);
    }
  });

  it('returns no changes when projects and option arrays are equal by value', () => {
    const recordedProject: ConsoleProject = {
      ...project,
      visibleAssigneeLogins: ['agent-1'],
      statusOptions: [{ name: 'Todo', color: 'gray' }],
      agentOptions: [
        { agentOptionId: 'agent-1', name: 'Agent 1', color: 'blue' },
      ],
    };
    const currentProject: ConsoleProject = {
      ...recordedProject,
      visibleAssigneeLogins: ['agent-1'],
      statusOptions: [{ name: 'Todo', color: 'gray' }],
      agentOptions: [
        { agentOptionId: 'agent-1', name: 'Agent 1', color: 'blue' },
      ],
    };

    expect(
      consoleProjectChangesCompute(recordedProject, currentProject),
    ).toEqual([]);
  });
});
