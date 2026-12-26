import { readConsoleWebPushCurrentRevision } from './consoleWebPushRevision';

const readerWithRevisions = (revisions: Record<string, number>) => ({
  readLists: jest.fn((_dataDirectory: string, projectCode: string) => ({
    kind: 'ok',
    body: { revision: revisions[projectCode] },
  })),
});

describe('readConsoleWebPushCurrentRevision', () => {
  it.each([
    {
      name: 'sums the revisions of all projects',
      revisions: { alpha: 5, beta: 7 },
      expected: 12,
    },
    {
      name: 'changes when a project below the highest revision advances',
      revisions: { alpha: 6, beta: 7 },
      expected: 13,
    },
  ])('$name', ({ revisions, expected }) => {
    const current = readConsoleWebPushCurrentRevision({
      reader: readerWithRevisions(revisions),
      dataDirectory: '/data',
      projectCodes: Object.keys(revisions),
    });

    expect(current).toBe(expected);
  });
});
