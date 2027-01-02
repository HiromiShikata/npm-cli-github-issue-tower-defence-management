import 'fake-indexeddb/auto';
import { readLocalItemBodyCopy } from './consoleApi';

const ITEM_URL = 'https://github.com/o/r/issues/1';

const CACHE_OPEN_FAILURES: { name: string; open: () => Promise<never> }[] = [
  {
    name: 'throws synchronously',
    open: () => {
      throw new TypeError(
        "Cannot read properties of undefined (reading 'open')",
      );
    },
  },
  {
    name: 'rejects asynchronously',
    open: () => Promise.reject(new Error('cache storage unavailable')),
  },
];

describe('readLocalItemBodyCopy when the cache cannot be opened', () => {
  afterEach(() => {
    Reflect.deleteProperty(globalThis as Record<string, unknown>, 'caches');
    jest.restoreAllMocks();
  });

  test.each(CACHE_OPEN_FAILURES)(
    'returns null and logs a warning when caches.open $name',
    async ({ open }) => {
      Object.defineProperty(globalThis, 'caches', {
        value: { open },
        configurable: true,
        writable: true,
      });
      const warn = jest
        .spyOn(console, 'warn')
        .mockImplementation(() => undefined);

      await expect(readLocalItemBodyCopy(ITEM_URL)).resolves.toBeNull();

      expect(warn).toHaveBeenCalledWith(
        'Failed to read the local copy of a console response:',
        expect.anything(),
      );
    },
  );
});
