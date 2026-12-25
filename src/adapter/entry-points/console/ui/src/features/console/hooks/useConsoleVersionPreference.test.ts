import { act, renderHook } from '@testing-library/react';
import type { ConsoleTabName } from '../logic/types';
import { useConsoleVersionPreference } from './useConsoleVersionPreference';

const target = { pjcode: 'demo-project', tabName: 'prs' as ConsoleTabName };

describe('useConsoleVersionPreference', () => {
  const originalLocation = window.location;

  beforeEach(() => {
    localStorage.clear();
  });

  afterEach(() => {
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: originalLocation,
    });
    jest.restoreAllMocks();
  });

  const installLocationAssignMock = () => {
    const assign = jest.fn();
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: { ...originalLocation, assign },
    });
    return assign;
  };

  it('defaults to V1 when nothing is stored', () => {
    const { result } = renderHook(() => useConsoleVersionPreference());

    expect(result.current.selectedVersion).toBe('v1');
  });

  it('stores V1 without navigating', () => {
    const assign = installLocationAssignMock();
    const { result } = renderHook(() => useConsoleVersionPreference());

    act(() => {
      result.current.selectVersion('v1', target);
    });

    expect(localStorage.getItem('tdpm-console-version')).toBe('v1');
    expect(result.current.selectedVersion).toBe('v1');
    expect(assign).not.toHaveBeenCalled();
  });

  it('stores V2 and navigates to the same tab in V2', () => {
    const assign = installLocationAssignMock();
    const { result } = renderHook(() => useConsoleVersionPreference());

    act(() => {
      result.current.selectVersion('v2', target);
    });

    expect(localStorage.getItem('tdpm-console-version')).toBe('v2');
    expect(result.current.selectedVersion).toBe('v2');
    expect(assign).toHaveBeenCalledWith('/v2/projects/demo-project/prs');
  });
});
