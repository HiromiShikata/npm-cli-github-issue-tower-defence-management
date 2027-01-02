import { repositoryNameWithOwnerOf } from './repositoryNameWithOwner';

describe('repositoryNameWithOwnerOf', () => {
  it.each([
    {
      name: 'uses the first repository for the first dashboard project',
      repositories: { alpha: ['owner/alpha', 'owner/second'] },
      dashboardProjects: ['alpha'],
      expected: 'owner/alpha',
    },
    {
      name: 'returns an empty name for an unknown dashboard project',
      repositories: { alpha: ['owner/alpha'] },
      dashboardProjects: ['unknown'],
      expected: '',
    },
    {
      name: 'returns an empty name when repositories are unavailable',
      repositories: null,
      dashboardProjects: ['alpha'],
      expected: '',
    },
    {
      name: 'returns an empty name when no dashboard project is selected',
      repositories: { alpha: ['owner/alpha'] },
      dashboardProjects: [],
      expected: '',
    },
  ])('$name', ({ repositories, dashboardProjects, expected }) => {
    expect(repositoryNameWithOwnerOf(repositories, dashboardProjects)).toBe(
      expected,
    );
  });
});
