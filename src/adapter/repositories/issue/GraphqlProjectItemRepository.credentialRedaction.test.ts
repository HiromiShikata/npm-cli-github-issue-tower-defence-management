import { inspect } from 'util';
import { GraphqlProjectItemRepository } from './GraphqlProjectItemRepository';
import { LocalStorageRepository } from '../LocalStorageRepository';

describe('GraphqlProjectItemRepository GitHub error logging', () => {
  it('does not print a GitHub credential when fetchItemId receives HTTP 401', async () => {
    const token = 'ghs_' + 'TESTSYNTHETIC0123456789abcdef';
    const originalFetch = globalThis.fetch;
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    globalThis.fetch = jest.fn(
      async () => new Response('Unauthorized', { status: 401 }),
    );

    try {
      const repository = new GraphqlProjectItemRepository(
        new LocalStorageRepository(),
        token,
      );
      await repository.fetchItemId('project-id', 'owner', 'repo', 123);
      const output = inspect(errorSpy.mock.calls, { depth: null });

      expect(output).not.toContain(token);
      expect(output.toLowerCase()).not.toContain('authorization');
    } finally {
      globalThis.fetch = originalFetch;
      errorSpy.mockRestore();
    }
  });
});
