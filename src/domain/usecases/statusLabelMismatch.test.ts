import { hasStatusLabelMismatch } from './statusLabelMismatch';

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
