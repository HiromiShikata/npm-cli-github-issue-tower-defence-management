import type { ConsoleTabName } from '../logic/types';
import type { ConsoleVersion } from './consoleVersionPreference';
import {
  buildV2ConsoleTabPath,
  CONSOLE_VERSION_STORAGE_KEY,
  decideConsoleVersionStartupRedirect,
  parseConsoleTabPath,
  parseStoredConsoleVersion,
  selectConsoleVersion,
} from './consoleVersionPreference';

describe('parseStoredConsoleVersion', () => {
  test.each([
    ['v2', 'v2'],
    [null, 'v1'],
    ['', 'v1'],
    ['v3', 'v1'],
  ])('parses %p as %p', (raw, expected) => {
    expect(parseStoredConsoleVersion(raw)).toBe(expected);
  });
});

describe('buildV2ConsoleTabPath', () => {
  test.each([
    ['demo-project', 'prs', '/v2/projects/demo-project/prs'],
    ['project with spaces', 'todo-by-human', '/v2/projects/project%20with%20spaces/todo-by-human'],
  ] as [string, ConsoleTabName, string][])('builds %p and %p as %p', (pjcode, tabName, expected) => {
    expect(buildV2ConsoleTabPath({ pjcode, tabName })).toBe(expected);
  });
});

describe('parseConsoleTabPath', () => {
  test.each([
    ['/projects/demo-project/prs', { pjcode: 'demo-project', tabName: 'prs' }],
    ['/projects/project%20with%20spaces/stories/', { pjcode: 'project with spaces', tabName: 'stories' }],
    ['/projects/demo-project', null],
    ['/projects/demo-project/prs/extra', null],
    ['/projects/demo-project/unknown', null],
    ['/v2/projects/demo-project/prs', null],
    ['/', null],
  ] as [string, { pjcode: string; tabName: ConsoleTabName } | null][])('parses %p as %p', (pathname, expected) => {
    expect(parseConsoleTabPath(pathname)).toEqual(expected);
  });
});

describe('decideConsoleVersionStartupRedirect', () => {
  test.each([
    ['v2', '/projects/demo-project/prs', '/v2/projects/demo-project/prs'],
    [null, '/projects/demo-project/prs', null],
    ['v1', '/projects/demo-project/prs', null],
    ['unexpected', '/projects/demo-project/prs', null],
    ['v2', '/projects/demo-project', null],
    ['v2', '/v2/projects/demo-project/prs', null],
  ] as [string | null, string, string | null][])('decides %p at %p as %p', (storedValue, pathname, expected) => {
    expect(decideConsoleVersionStartupRedirect({ storedValue, pathname })).toBe(expected);
  });
});

test('uses the agreed storage key', () => {
  expect(CONSOLE_VERSION_STORAGE_KEY).toBe('tdpm-console-version');
});

describe('selectConsoleVersion', () => {
  test.each([
    ['v1', false, undefined],
    ['v2', true, '/v2/projects/project%20with%20spaces/prs'],
  ] as [ConsoleVersion, boolean, string | undefined][])('%s stores the preference and navigates as required', (version, shouldNavigate, expectedPath) => {
    const writeStoredValue = jest.fn();
    const navigateTo = jest.fn();

    selectConsoleVersion(
      { writeStoredValue, navigateTo },
      { version, pjcode: 'project with spaces', tabName: 'prs' },
    );

    expect(writeStoredValue).toHaveBeenCalledWith(version);
    expect(writeStoredValue.mock.invocationCallOrder[0]).toBeLessThan(
      navigateTo.mock.invocationCallOrder[0] ?? Number.POSITIVE_INFINITY,
    );
    if (shouldNavigate) {
      expect(navigateTo).toHaveBeenCalledWith(expectedPath);
    } else {
      expect(navigateTo).not.toHaveBeenCalled();
    }
  });
});
