import { act, renderHook } from '@testing-library/react';
import {
  COMMENT_FOLD_SETTINGS_KEY,
  DEFAULT_COMMENT_FOLD_LATEST_COUNT,
  DEFAULT_COMMENT_FOLD_OLDEST_COUNT,
} from '../logic/commentFoldSettings';
import { useConsoleCommentFoldSettings } from './useConsoleCommentFoldSettings';

describe('useConsoleCommentFoldSettings', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('loads the saved counts into the draft when Max settings opens', () => {
    localStorage.setItem(
      COMMENT_FOLD_SETTINGS_KEY,
      JSON.stringify({ oldestCount: 3, latestCount: 4 }),
    );
    const { result } = renderHook(() => useConsoleCommentFoldSettings(true));
    expect(result.current.draft).toEqual({ oldestCount: 3, latestCount: 4 });
  });

  it('starts from the defaults when nothing has been saved', () => {
    const { result } = renderHook(() => useConsoleCommentFoldSettings(true));
    expect(result.current.draft).toEqual({
      oldestCount: DEFAULT_COMMENT_FOLD_OLDEST_COUNT,
      latestCount: DEFAULT_COMMENT_FOLD_LATEST_COUNT,
    });
  });

  it('writes the edited draft to localStorage and exposes it as saved on save', () => {
    const { result } = renderHook(() => useConsoleCommentFoldSettings(true));
    act(() => {
      result.current.changeDraftOldestCount(6);
    });
    act(() => {
      result.current.save();
    });
    expect(
      JSON.parse(localStorage.getItem(COMMENT_FOLD_SETTINGS_KEY) as string),
    ).toEqual({
      oldestCount: 6,
      latestCount: DEFAULT_COMMENT_FOLD_LATEST_COUNT,
    });
    expect(result.current.saved).toEqual({
      oldestCount: 6,
      latestCount: DEFAULT_COMMENT_FOLD_LATEST_COUNT,
    });
  });

  it('keeps saved unchanged until save is called', () => {
    const { result } = renderHook(() => useConsoleCommentFoldSettings(true));
    act(() => {
      result.current.changeDraftLatestCount(9);
    });
    expect(result.current.draft.latestCount).toBe(9);
    expect(result.current.saved.latestCount).toBe(
      DEFAULT_COMMENT_FOLD_LATEST_COUNT,
    );
    expect(localStorage.getItem(COMMENT_FOLD_SETTINGS_KEY)).toBeNull();
  });

  it('discards an unsaved draft when Max settings is closed and reopened', () => {
    const { result, rerender } = renderHook(
      ({ isOpen }: { isOpen: boolean }) =>
        useConsoleCommentFoldSettings(isOpen),
      { initialProps: { isOpen: true } },
    );
    act(() => {
      result.current.changeDraftOldestCount(9);
    });
    rerender({ isOpen: false });
    rerender({ isOpen: true });
    expect(result.current.draft).toEqual(result.current.saved);
    expect(result.current.draft.oldestCount).toBe(
      DEFAULT_COMMENT_FOLD_OLDEST_COUNT,
    );
  });
});
