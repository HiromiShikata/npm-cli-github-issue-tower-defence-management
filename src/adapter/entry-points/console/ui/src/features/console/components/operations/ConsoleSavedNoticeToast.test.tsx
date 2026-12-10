import { act, render } from '@testing-library/react';
import { ACTION_TOAST_DELAY_MS } from '../../logic/actionToast';
import { ConsoleSavedNoticeToast } from './ConsoleSavedNoticeToast';

describe('ConsoleSavedNoticeToast', () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('renders the complete saved message in a status element', () => {
    const message =
      'Reactivation Trigger saved: depended issue https://github.com/owner/repo/issues/1, 2026-12-14 01:00 UTC';
    const { getByRole } = render(
      <ConsoleSavedNoticeToast message={message} onDismiss={jest.fn()} />,
    );
    expect(getByRole('status')).toHaveTextContent(message);
  });

  it('dismisses exactly once after five seconds and not before', () => {
    const onDismiss = jest.fn();
    render(
      <ConsoleSavedNoticeToast message="saved" onDismiss={onDismiss} />,
    );
    act(() => {
      jest.advanceTimersByTime(ACTION_TOAST_DELAY_MS - 1);
    });
    expect(onDismiss).not.toHaveBeenCalled();
    act(() => {
      jest.advanceTimersByTime(1);
    });
    expect(onDismiss).toHaveBeenCalledTimes(1);
    act(() => {
      jest.advanceTimersByTime(ACTION_TOAST_DELAY_MS);
    });
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it('keeps the original five second timer when the parent passes a new dismiss callback', () => {
    const onDismissA = jest.fn();
    const onDismissB = jest.fn();
    const { rerender } = render(
      <ConsoleSavedNoticeToast message="saved" onDismiss={onDismissA} />,
    );
    act(() => {
      jest.advanceTimersByTime(3000);
    });
    rerender(
      <ConsoleSavedNoticeToast message="saved" onDismiss={onDismissB} />,
    );
    act(() => {
      jest.advanceTimersByTime(1999);
    });
    expect(onDismissA).not.toHaveBeenCalled();
    expect(onDismissB).not.toHaveBeenCalled();
    act(() => {
      jest.advanceTimersByTime(1);
    });
    expect(onDismissB).toHaveBeenCalledTimes(1);
    expect(onDismissA).not.toHaveBeenCalled();
  });
});
