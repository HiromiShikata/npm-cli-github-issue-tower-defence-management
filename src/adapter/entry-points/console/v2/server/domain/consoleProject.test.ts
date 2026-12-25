import type { ConsoleProject } from './consoleProject';

describe('ConsoleProject', () => {
  it('accepts and preserves V2 project settings and status options', () => {
    const project: ConsoleProject = {
      pjcode: 'project-code',
      name: 'Project name',
      githubProjectUrl: 'https://github.com/orgs/example/projects/1',
      assigneeLogin: 'assignee-login',
      visibleAssigneeLogins: ['visible-login-1', 'visible-login-2'],
      workflowBlockerStoryName: 'Workflow blocker',
      statusOptions: [
        { name: 'Todo', color: '#ffffff' },
        { name: 'Done', color: '#000000' },
      ],
    };

    expect(project).toEqual({
      pjcode: 'project-code',
      name: 'Project name',
      githubProjectUrl: 'https://github.com/orgs/example/projects/1',
      assigneeLogin: 'assignee-login',
      visibleAssigneeLogins: ['visible-login-1', 'visible-login-2'],
      workflowBlockerStoryName: 'Workflow blocker',
      statusOptions: [
        { name: 'Todo', color: '#ffffff' },
        { name: 'Done', color: '#000000' },
      ],
    });
  });

  it('accepts a null workflow blocker story name', () => {
    const project: ConsoleProject = {
      pjcode: 'project-code',
      name: 'Project name',
      githubProjectUrl: 'https://github.com/orgs/example/projects/1',
      workflowBlockerStoryName: null,
    };

    expect(project.workflowBlockerStoryName).toBeNull();
  });
});
