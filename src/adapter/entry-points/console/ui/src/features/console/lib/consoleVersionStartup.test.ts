import { CONSOLE_VERSION_STORAGE_KEY } from './consoleVersionPreference';
import { redirectToStoredConsoleVersion } from './consoleVersionStartup';

describe('redirectToStoredConsoleVersion', () => {
  test.each([
    ['v2', '/projects/demo-project/prs', true, '/v2/projects/demo-project/prs'],
    [null, '/projects/demo-project/prs', false, null],
    ['v1', '/projects/demo-project/prs', false, null],
    ['unexpected', '/projects/demo-project/prs', false, null],
    ['v2', '/', true, '/v2/'],
    ['v2', '/projects/demo-project', false, null],
  ] as [string | null, string, boolean, string | null][])(
    'handles %p at %p',
    (storedValue, pathname, expectedResult, expectedPath) => {
      const replace = jest.fn();
      const localStorage = {
        getItem: jest.fn(() => storedValue),
      } as unknown as Storage;
      const location = { pathname, replace } as unknown as Location;

      expect(redirectToStoredConsoleVersion({ localStorage, location })).toBe(
        expectedResult,
      );
      expect(localStorage.getItem).toHaveBeenCalledWith(
        CONSOLE_VERSION_STORAGE_KEY,
      );
      if (expectedPath === null) {
        expect(replace).not.toHaveBeenCalled();
      } else {
        expect(replace).toHaveBeenCalledTimes(1);
        expect(replace).toHaveBeenCalledWith(expectedPath);
      }
    },
  );

  test.each([
    ['v2', '/', true, '/v2/'],
    ['v2', '/projects/acme', false, null],
  ] as [string | null, string, boolean, string | null][])(
    'redirects eligible root and project paths for %p at %p',
    (storedValue, pathname, expectedResult, expectedPath) => {
      const replace = jest.fn();
      const localStorage = {
        getItem: jest.fn(() => storedValue),
      } as unknown as Storage;
      const location = { pathname, replace } as unknown as Location;

      expect(redirectToStoredConsoleVersion({ localStorage, location })).toBe(
        expectedResult,
      );
      expect(localStorage.getItem).toHaveBeenCalledWith(
        CONSOLE_VERSION_STORAGE_KEY,
      );
      if (expectedPath === null) {
        expect(replace).not.toHaveBeenCalled();
      } else {
        expect(replace).toHaveBeenCalledWith(expectedPath);
      }
    },
  );
});
