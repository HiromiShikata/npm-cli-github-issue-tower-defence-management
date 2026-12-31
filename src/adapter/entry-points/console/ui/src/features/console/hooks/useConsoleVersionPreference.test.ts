import { act, renderHook } from '@testing-library/react';
import { CONSOLE_VERSION_STORAGE_KEY } from '../lib/consoleVersionPreference';
import type { ConsoleTabName } from '../logic/types';
import { useConsoleVersionPreference } from './useConsoleVersionPreference';

const target = { pjcode: 'demo-project', tabName: 'prs' as ConsoleTabName };

describe('useConsoleVersionPreference', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('defaults to V1 when nothing is stored', () => {
    const { result } = renderHook(() => useConsoleVersionPreference());

    expect(result.current.selectedVersion).toBe('v1');
  });

  test.each(['v1', 'v2'] as const)(
    'writes the selected version under the canonical storage key: %s',
    (version) => {
      const navigateTo = jest.fn();
      const { result } = renderHook(() =>
        useConsoleVersionPreference(navigateTo),
      );

      act(() => {
        result.current.selectVersion(version, target);
      });

      expect(localStorage.getItem(CONSOLE_VERSION_STORAGE_KEY)).toBe(version);
    },
  );

  it('stores V1 without navigating', () => {
    const navigateTo = jest.fn();
    const { result } = renderHook(() =>
      useConsoleVersionPreference(navigateTo),
    );

    act(() => {
      result.current.selectVersion('v1', target);
    });

    expect(localStorage.getItem(CONSOLE_VERSION_STORAGE_KEY)).toBe('v1');
    expect(result.current.selectedVersion).toBe('v1');
    expect(navigateTo).not.toHaveBeenCalled();
  });

  it('stores V2 and navigates to the same tab in V2', () => {
    const navigateTo = jest.fn();
    const { result } = renderHook(() =>
      useConsoleVersionPreference(navigateTo),
    );

    act(() => {
      result.current.selectVersion('v2', {
        ...target,
        pjcode: 'demo project',
      });
    });

    expect(localStorage.getItem(CONSOLE_VERSION_STORAGE_KEY)).toBe('v2');
    expect(result.current.selectedVersion).toBe('v2');
    expect(navigateTo).toHaveBeenCalledWith('/v2/projects/demo%20project/prs');
  });
});
