import { parseNameWithOwner } from './nameWithOwner';

describe('parseNameWithOwner', () => {
  it.each([
    {
      value: 'Owner/repo.name-1_x',
      expected: { owner: 'Owner', repositoryName: 'repo.name-1_x' },
    },
  ])('parses valid nameWithOwner values', ({ value, expected }) => {
    expect(parseNameWithOwner(value)).toEqual(expected);
  });

  it.each(['../user', './repo', 'owner/..', 'owner/.', '../..'])(
    'returns null for malformed nameWithOwner value %s',
    (value) => {
      expect(parseNameWithOwner(value)).toBeNull();
    },
  );
});
