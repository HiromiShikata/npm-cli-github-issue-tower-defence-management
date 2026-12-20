import { parseConsoleSyncPayload } from './consoleSyncPayload';

const validPayload = {
  schemaVersion: 1,
  pjcode: 'acme',
  syncedAt: '2026-12-19T00:00:00.000Z',
  lists: {},
  details: [],
  revision: 1,
  sinceRevision: null,
  detailProjectItemIds: [],
  completeness: { itemCount: 0, commentsCompleteCount: 0 },
};

describe('parseConsoleSyncPayload', () => {
  it.each([
    ['a schema version other than 1', { ...validPayload, schemaVersion: 2 }],
    [
      'missing revision',
      Object.fromEntries(
        Object.entries(validPayload).filter(([key]) => key !== 'revision'),
      ),
    ],
    ['string sinceRevision', { ...validPayload, sinceRevision: '1' }],
    [
      'non-string detailProjectItemIds entry',
      { ...validPayload, detailProjectItemIds: [1] },
    ],
    [
      'detail without revision',
      {
        ...validPayload,
        details: [
          { projectItemId: 'PVTI_1', url: 'https://github.com/o/r/issues/1' },
        ],
      },
    ],
    ['null', null],
    ['an array', []],
    ['a string', 'payload'],
  ])('rejects %s as invalid', (_name, value) => {
    expect(parseConsoleSyncPayload(value)).toMatchObject({ kind: 'invalid' });
  });

  it('returns a valid payload unchanged', () => {
    expect(parseConsoleSyncPayload(validPayload)).toEqual(validPayload);
  });
});

describe('console sync tags', () => {
  it.each([
    {
      syncTag: '1:no-timer',
      expected: { ...validPayload, syncTag: '1:no-timer' },
    },
    { syncTag: undefined, expected: validPayload },
  ])('accepts an optional string syncTag', ({ syncTag, expected }) => {
    const payload =
      syncTag === undefined ? validPayload : { ...validPayload, syncTag };
    expect(parseConsoleSyncPayload(payload)).toEqual(expected);
  });

  it('rejects a non-string syncTag', () => {
    expect(
      parseConsoleSyncPayload({ ...validPayload, syncTag: 1 }),
    ).toMatchObject({ kind: 'invalid' });
  });
});
