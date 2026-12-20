import { parseConsoleSyncPayload } from './consoleSyncPayload';

const validPayload = {
  schemaVersion: 1,
  pjcode: 'acme',
  syncedAt: '2026-12-19T00:00:00.000Z',
  lists: {},
  details: [],
  completeness: { itemCount: 0, commentsCompleteCount: 0 },
};

describe('parseConsoleSyncPayload', () => {
  it.each([
    ['a schema version other than 1', { ...validPayload, schemaVersion: 2 }],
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
