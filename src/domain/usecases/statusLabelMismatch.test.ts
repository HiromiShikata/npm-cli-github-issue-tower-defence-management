import {
  hasStatusLabelMismatch,
  statusLabelTargetNameOf,
} from './statusLabelMismatch';

describe('hasStatusLabelMismatch', () => {
  it.each([
    {
      name: 'matching label',
      issue: {
        status: 'Awaiting Workspace',
        labels: ['status:Awaiting Workspace'],
      },
      expected: false,
    },
    {
      name: 'mismatched label',
      issue: { status: 'Awaiting Workspace', labels: ['status:todo-by-human'] },
      expected: true,
    },
    {
      name: 'case, space, dash, and underscore differences',
      issue: { status: 'Todo by human', labels: ['STATUS:todo_by-human'] },
      expected: false,
    },
    {
      name: 'no status label',
      issue: { status: 'Awaiting Workspace', labels: ['category:impl'] },
      expected: false,
    },
    {
      name: 'non-status labels only',
      issue: { status: null, labels: ['agent', 'category:impl'] },
      expected: false,
    },
    {
      name: 'one mismatching label among multiple status labels',
      issue: {
        status: 'Awaiting Workspace',
        labels: ['status:Awaiting Workspace', 'status:Todo by human'],
      },
      expected: true,
    },
    {
      name: 'null status',
      issue: { status: null, labels: ['status:Todo by human'] },
      expected: true,
    },
    {
      name: 'empty labels',
      issue: { status: 'Awaiting Workspace', labels: [] },
      expected: false,
    },
  ])('returns $expected for $name', ({ issue, expected }) => {
    expect(hasStatusLabelMismatch(issue)).toBe(expected);
  });
});

describe('statusLabelTargetNameOf', () => {
  it('returns the matching status target name only for mismatched status labels', () => {
    const cases = [
      {
        issue: { status: 'In Progress', labels: ['status:Done'] },
        statuses: [{ name: 'Done' }],
        expected: 'Done',
      },
      {
        issue: { status: 'In Progress', labels: ['status:in-progress'] },
        statuses: [{ name: 'In Progress' }],
        expected: null,
      },
      {
        issue: { status: 'Todo', labels: ['status:Review Ready'] },
        statuses: [{ name: 'Review ready' }],
        expected: 'Review ready',
      },
      {
        issue: { status: 'Todo', labels: ['STATUS:Done'] },
        statuses: [{ name: 'Done' }],
        expected: 'Done',
      },
      {
        issue: { status: 'Todo', labels: ['status:Unknown'] },
        statuses: [{ name: 'Done' }],
        expected: null,
      },
      {
        issue: { status: 'Todo', labels: ['bug'] },
        statuses: [{ name: 'Done' }],
        expected: null,
      },
      {
        issue: { status: 'Todo', labels: ['status:Done', 'status:Blocked'] },
        statuses: [{ name: 'Blocked' }, { name: 'Done' }],
        expected: 'Done',
      },
      {
        issue: { status: 'Todo', labels: ['status:Todo', 'status:Done'] },
        statuses: [{ name: 'Todo' }, { name: 'Done' }],
        expected: 'Todo',
      },
      {
        issue: { status: 'Done', labels: ['status:Todo', 'status:Done'] },
        statuses: [{ name: 'Todo' }, { name: 'Done' }],
        expected: 'Todo',
      },
      {
        issue: { status: 'Todo', labels: ['status:Todo'] },
        statuses: [{ name: 'Todo' }, { name: 'Done' }],
        expected: null,
      },
      {
        issue: { status: null, labels: ['status:Done'] },
        statuses: [{ name: 'Done' }],
        expected: 'Done',
      },
    ];

    for (const testCase of cases) {
      expect(statusLabelTargetNameOf(testCase.issue, testCase.statuses)).toBe(
        testCase.expected,
      );
    }
  });
});
