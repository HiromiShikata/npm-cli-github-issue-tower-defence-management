import { isPullRequestWorkflowTriggered } from './pullRequestWorkflowTriggers';

type WorkflowTriggerCase = {
  name: string;
  workflowYaml: string;
  baseBranch?: string;
  changedFiles?: readonly string[] | null;
  expected: boolean;
};

describe('isPullRequestWorkflowTriggered', () => {
  const cases: WorkflowTriggerCase[] = [
    {
      name: 'on string names the pull_request event',
      workflowYaml: 'on: pull_request',
      expected: true,
    },
    {
      name: 'on array includes pull_request_target',
      workflowYaml: 'on: [push, pull_request_target]',
      expected: true,
    },
    {
      name: 'on map includes pull_request_target',
      workflowYaml: 'on:\n  pull_request_target: {}',
      expected: true,
    },
    {
      name: 'on map runs pull_request_target when pull_request paths do not match',
      workflowYaml:
        'on:\n  pull_request:\n    paths: [docs/**]\n  pull_request_target: {}',
      changedFiles: ['src/a.ts'],
      expected: true,
    },
    {
      name: 'on map runs pull_request_target regardless of trigger key order',
      workflowYaml:
        'on:\n  pull_request_target: {}\n  pull_request:\n    paths: [docs/**]',
      changedFiles: ['src/a.ts'],
      expected: true,
    },
    {
      name: 'on map runs pull_request_target when pull_request branches do not match',
      workflowYaml:
        'on:\n  pull_request:\n    branches: [develop]\n  pull_request_target: {}',
      baseBranch: 'main',
      changedFiles: ['src/a.ts'],
      expected: true,
    },
    {
      name: 'on map runs when either pull request trigger paths match',
      workflowYaml:
        'on:\n  pull_request:\n    paths: [docs/**]\n  pull_request_target:\n    paths: [src/**]',
      changedFiles: ['src/a.ts'],
      expected: true,
    },
    {
      name: 'on map declares both pull request triggers with matching paths',
      workflowYaml:
        'on:\n  pull_request:\n    paths: [src/**]\n  pull_request_target:\n    paths: [src/**]',
      changedFiles: ['src/index.ts'],
      expected: true,
    },
    {
      name: 'on map does not run when neither pull request trigger paths match',
      workflowYaml:
        'on:\n  pull_request:\n    paths: [docs/**]\n  pull_request_target:\n    paths: [src/**]',
      changedFiles: ['README.md'],
      expected: false,
    },
    {
      name: 'workflow_call and push are not pull request triggers',
      workflowYaml: 'on: [workflow_call, push]',
      expected: false,
    },
    {
      name: 'branches matches the base branch',
      workflowYaml: 'on:\n  pull_request:\n    branches: [main]',
      baseBranch: 'main',
      expected: true,
    },
    {
      name: 'branches excludes a different base branch',
      workflowYaml: 'on:\n  pull_request:\n    branches: [main]',
      baseBranch: 'develop',
      expected: false,
    },
    {
      name: 'branches-ignore excludes the base branch',
      workflowYaml: 'on:\n  pull_request:\n    branches-ignore: [main]',
      baseBranch: 'main',
      expected: false,
    },
    {
      name: 'branches-ignore allows a different base branch',
      workflowYaml: 'on:\n  pull_request:\n    branches-ignore: [main]',
      baseBranch: 'develop',
      expected: true,
    },
    {
      name: 'paths star matches one path segment',
      workflowYaml: 'on:\n  pull_request:\n    paths: [src/*]',
      changedFiles: ['src/index.ts'],
      expected: true,
    },
    {
      name: 'paths star does not match across slash',
      workflowYaml: 'on:\n  pull_request:\n    paths: [src/*]',
      changedFiles: ['src/lib/index.ts'],
      expected: false,
    },
    {
      name: 'paths double star matches across directories',
      workflowYaml: 'on:\n  pull_request:\n    paths: [src/**]',
      changedFiles: ['src/lib/index.ts'],
      expected: true,
    },
    {
      name: 'paths-ignore rejects when every changed file is ignored',
      workflowYaml: 'on:\n  pull_request:\n    paths-ignore: [docs/**]',
      changedFiles: ['docs/README.md'],
      expected: false,
    },
    {
      name: 'paths-ignore triggers when a changed file is not ignored',
      workflowYaml: 'on:\n  pull_request:\n    paths-ignore: [docs/**]',
      changedFiles: ['docs/README.md', 'src/index.ts'],
      expected: true,
    },
    {
      name: 'paths question mark matches zero preceding characters',
      workflowYaml: 'on:\n  pull_request:\n    paths: [src/file?.ts]',
      changedFiles: ['src/file.ts'],
      expected: true,
    },
    {
      name: 'paths question mark matches one preceding character',
      workflowYaml: 'on:\n  pull_request:\n    paths: [src/file?.ts]',
      changedFiles: ['src/fil.ts'],
      expected: true,
    },
    {
      name: 'paths question mark does not match an unrelated character',
      workflowYaml: 'on:\n  pull_request:\n    paths: [src/file?.ts]',
      changedFiles: ['src/file1.ts'],
      expected: false,
    },
    {
      name: 'paths plus matches one preceding character',
      workflowYaml: 'on:\n  pull_request:\n    paths: [src/file+.ts]',
      changedFiles: ['src/file.ts'],
      expected: true,
    },
    {
      name: 'paths plus matches multiple preceding characters',
      workflowYaml: 'on:\n  pull_request:\n    paths: [src/file+.ts]',
      changedFiles: ['src/fileee.ts'],
      expected: true,
    },
    {
      name: 'paths plus does not match zero preceding characters',
      workflowYaml: 'on:\n  pull_request:\n    paths: [src/file+.ts]',
      changedFiles: ['src/fil.ts'],
      expected: false,
    },
    {
      name: 'paths plus does not match an unrelated character sequence',
      workflowYaml: 'on:\n  pull_request:\n    paths: [src/file+.ts]',
      changedFiles: ['src/file123.ts'],
      expected: false,
    },
    {
      name: 'paths optional bracket expression matches no character',
      workflowYaml: 'on:\n  pull_request:\n    paths: ["src/[ab]?.ts"]',
      changedFiles: ['src/.ts'],
      expected: true,
    },
    {
      name: 'paths optional bracket expression matches one listed character',
      workflowYaml: 'on:\n  pull_request:\n    paths: ["src/[ab]?.ts"]',
      changedFiles: ['src/a.ts'],
      expected: true,
    },
    {
      name: 'paths optional bracket expression does not match two characters',
      workflowYaml: 'on:\n  pull_request:\n    paths: ["src/[ab]?.ts"]',
      changedFiles: ['src/ab.ts'],
      expected: false,
    },
    {
      name: 'paths optional bracket expression does not match an unlisted character',
      workflowYaml: 'on:\n  pull_request:\n    paths: ["src/[ab]?.ts"]',
      changedFiles: ['src/c.ts'],
      expected: false,
    },
    {
      name: 'paths bracket expression matches its character set',
      workflowYaml: 'on:\n  pull_request:\n    paths: [src/file[0-9].ts]',
      changedFiles: ['src/file7.ts'],
      expected: true,
    },
    {
      name: 'paths negation order lets a later positive pattern restore a match',
      workflowYaml:
        'on:\n  pull_request:\n    paths: ["**", "!docs/**", "docs/README.md"]',
      changedFiles: ['docs/README.md'],
      expected: true,
    },
    {
      name: 'paths negation order lets a later negative pattern remove a match',
      workflowYaml:
        'on:\n  pull_request:\n    paths: ["**", "docs/**", "!docs/private/**"]',
      changedFiles: ['docs/private/data.txt'],
      expected: false,
    },
    {
      name: 'paths leading dot slash is not a repository-relative match',
      workflowYaml: 'on:\n  pull_request:\n    paths: [./src/**]',
      changedFiles: ['src/index.ts'],
      expected: false,
    },
    {
      name: 'types absent uses opened synchronize and reopened defaults',
      workflowYaml: 'on:\n  pull_request: {}',
      expected: true,
    },
    {
      name: 'types labeled only does not include a default pull request action',
      workflowYaml: 'on:\n  pull_request:\n    types: [labeled]',
      expected: false,
    },
    {
      name: 'types including synchronize triggers',
      workflowYaml: 'on:\n  pull_request:\n    types: [synchronize]',
      expected: true,
    },
    {
      name: 'job if is ignored and the workflow is treated as triggering',
      workflowYaml:
        'on: pull_request\njobs:\n  build:\n    if: false\n    runs-on: ubuntu-latest',
      expected: true,
    },
    {
      name: 'unparseable YAML is treated as triggering',
      workflowYaml: 'on: [pull_request',
      expected: true,
    },
    {
      name: 'null changed files are treated as triggering',
      workflowYaml: 'on:\n  pull_request:\n    paths: [src/**]',
      changedFiles: null,
      expected: true,
    },
    {
      name: 'empty changed files do not match a paths filter',
      workflowYaml: 'on:\n  pull_request:\n    paths: [src/**]',
      changedFiles: [],
      expected: false,
    },
  ];

  it.each(cases)(
    '$name',
    ({ workflowYaml, baseBranch, changedFiles, expected }) => {
      expect(
        isPullRequestWorkflowTriggered(workflowYaml, {
          baseBranch: baseBranch ?? 'main',
          changedFiles: changedFiles === undefined ? [] : changedFiles,
        }),
      ).toBe(expected);
    },
  );

  it.each([
    {
      name: 'string form',
      workflowYaml: 'on: pull_request',
      expected: true,
    },
    {
      name: 'array form',
      workflowYaml: 'on: [push, pull_request]',
      expected: true,
    },
    {
      name: 'map form with types, branches, and paths',
      workflowYaml:
        'on:\n  pull_request:\n    types: [synchronize]\n    branches: [main]\n    paths: [src/**]',
      baseBranch: 'main',
      changedFiles: ['src/index.ts'],
      expected: true,
    },
    {
      name: 'map form filters out a nonmatching branch and path',
      workflowYaml:
        'on:\n  pull_request:\n    types: [synchronize]\n    branches: [main]\n    paths: [src/**]',
      baseBranch: 'develop',
      changedFiles: ['docs/README.md'],
      expected: false,
    },
  ])(
    'evaluates $name pull request workflow configuration',
    ({ workflowYaml, baseBranch, changedFiles, expected }) => {
      expect(
        isPullRequestWorkflowTriggered(workflowYaml, {
          baseBranch: baseBranch ?? 'main',
          changedFiles: changedFiles ?? [],
        }),
      ).toBe(expected);
    },
  );
});
