import { act, renderHook } from '@testing-library/react';
import { useConsoleStoryRowLayoutReady } from './useConsoleStoryRowLayoutReady';

describe('useConsoleStoryRowLayoutReady', () => {
  it('drops layout-ready on a viewport width change and restores it after two frames', () => {
    const animationFrames: FrameRequestCallback[] = [];
    jest
      .spyOn(window, 'requestAnimationFrame')
      .mockImplementation((callback) => {
        animationFrames.push(callback);
        return animationFrames.length;
      });
    jest.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {});

    const { result, rerender } = renderHook(
      ({ signature }: { signature: string }) =>
        useConsoleStoryRowLayoutReady(signature),
      { initialProps: { signature: 'story-layout-1' } },
    );
    const row = document.createElement('li');
    result.current.current = row;
    rerender({ signature: 'story-layout-2' });

    act(() => {
      animationFrames.shift()?.(0);
      animationFrames.shift()?.(0);
    });
    expect(row.classList.contains('console-story-list-row--layout-ready')).toBe(
      true,
    );

    act(() => {
      window.dispatchEvent(new Event('resize'));
    });
    expect(row.classList.contains('console-story-list-row--layout-ready')).toBe(
      false,
    );

    act(() => {
      animationFrames.shift()?.(0);
      animationFrames.shift()?.(0);
    });
    expect(row.classList.contains('console-story-list-row--layout-ready')).toBe(
      true,
    );
  });
});
