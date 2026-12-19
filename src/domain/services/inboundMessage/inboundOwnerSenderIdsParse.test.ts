import { parseInboundOwnerSenderIds } from './inboundOwnerSenderIdsParse';

describe('parseInboundOwnerSenderIds', () => {
  it.each([
    ['absent', {}, []],
    ['an empty list', { ownerSenderIds: [] }, []],
    [
      'a list of sender ids',
      { ownerSenderIds: ['users/123', 'users/456'] },
      ['users/123', 'users/456'],
    ],
  ])('returns the ids for %s', (_label, section, expected) => {
    expect(parseInboundOwnerSenderIds(section)).toEqual(expected);
  });

  it.each([
    ['a blank entry', { ownerSenderIds: [''] }],
    ['a whitespace-only entry', { ownerSenderIds: ['  '] }],
    ['a non-string entry', { ownerSenderIds: [123] }],
    ['a non-array value', { ownerSenderIds: 'users/123' }],
  ])('rejects %s with an error naming the key', (_label, section) => {
    expect(() => parseInboundOwnerSenderIds(section)).toThrow('ownerSenderIds');
  });
});
