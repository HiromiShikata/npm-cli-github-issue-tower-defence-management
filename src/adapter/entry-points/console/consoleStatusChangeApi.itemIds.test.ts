import { parseStatusChangeRequest } from './consoleStatusChangeApi';

const url = 'https://github.com/acme/repo/issues/1';
const itemIdsOf = (count: number) =>
  Array.from({ length: count }, (_, index) => `PVTI_${index + 1}`);
const itemsBody = (itemIds: unknown) => ({ projectId: 'PVT_1', itemIds });

describe('parseStatusChangeRequest', () => {
  it('accepts the urls form and the projectId with itemIds form, and rejects malformed bodies', () => {
    const cases: Array<{
      name: string;
      body: unknown;
      expected: ReturnType<typeof parseStatusChangeRequest>;
    }> = [
      {
        name: 'urls form with one URL',
        body: { urls: [url] },
        expected: { kind: 'urls', urls: [url] },
      },
      {
        name: 'urls form with 101 URLs',
        body: { urls: Array.from({ length: 101 }, () => url) },
        expected: null,
      },
      {
        name: 'items form with one item',
        body: itemsBody(['PVTI_1']),
        expected: { kind: 'items', projectId: 'PVT_1', itemIds: ['PVTI_1'] },
      },
      {
        name: 'items form with 100 items (upper bound accepted)',
        body: itemsBody(itemIdsOf(100)),
        expected: {
          kind: 'items',
          projectId: 'PVT_1',
          itemIds: itemIdsOf(100),
        },
      },
      {
        name: 'items form with 101 items (rejected)',
        body: itemsBody(itemIdsOf(101)),
        expected: null,
      },
      {
        name: 'items form with empty itemIds (rejected)',
        body: itemsBody([]),
        expected: null,
      },
      {
        name: 'items form with a non-string item id (rejected)',
        body: itemsBody(['PVTI_1', 3]),
        expected: null,
      },
      {
        name: 'items form without projectId (rejected)',
        body: { itemIds: ['PVTI_1'] },
        expected: null,
      },
      {
        name: 'items form with a non-string projectId (rejected)',
        body: { projectId: 1, itemIds: ['PVTI_1'] },
        expected: null,
      },
      {
        name: 'projectId without itemIds (rejected)',
        body: { projectId: 'PVT_1' },
        expected: null,
      },
      {
        name: 'body with urls and item fields keeps the urls form as before',
        body: { urls: [url], ...itemsBody(['PVTI_1']) },
        expected: { kind: 'urls', urls: [url] },
      },
      { name: 'null body', body: null, expected: null },
      { name: 'empty object', body: {}, expected: null },
    ];
    for (const testCase of cases) {
      expect({
        name: testCase.name,
        result: parseStatusChangeRequest(testCase.body),
      }).toEqual({ name: testCase.name, result: testCase.expected });
    }
  });
});
