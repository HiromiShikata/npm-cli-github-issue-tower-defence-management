import { act, renderHook } from '@testing-library/react';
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

  it('keeps V1 selected when V2 is stored', () => {
    localStorage.setItem('tdpm-console-version', 'v2');

    const { result } = renderHook(() => useConsoleVersionPreference());

    expect(result.current.selectedVersion).toBe('v1');
  });

  it('stores V1 without navigating', () => {
    const navigateTo = jest.fn();
    const { result } = renderHook(() =>
      useConsoleVersionPreference(navigateTo),
    );

    act(() => {
      result.current.selectVersion('v1', target);
    });

    expect(localStorage.getItem('tdpm-console-version')).toBe('v1');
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

    expect(localStorage.getItem('tdpm-console-version')).toBe('v2');
    expect(result.current.selectedVersion).toBe('v2');
    expect(navigateTo).toHaveBeenCalledWith('/v2/projects/demo%20project/prs');
  });
});
