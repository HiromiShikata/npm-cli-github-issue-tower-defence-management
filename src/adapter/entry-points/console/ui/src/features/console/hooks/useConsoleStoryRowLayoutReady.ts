import type { RefObject } from 'react';
import { useLayoutEffect, useRef } from 'react';

const CONSOLE_STORY_ROW_LAYOUT_READY_CLASS =
  'console-story-list-row--layout-ready';

export const useConsoleStoryRowLayoutReady = (
  layoutSignature: string,
): RefObject<HTMLLIElement | null> => {
  const rowRef = useRef<HTMLLIElement>(null);

  useLayoutEffect(() => {
    const row = rowRef.current;
    if (row === null) return;
    if (row.dataset.consoleStoryLayoutSignature === layoutSignature) return;
    delete row.dataset.consoleStoryLayoutSignature;
    row.classList.remove(CONSOLE_STORY_ROW_LAYOUT_READY_CLASS);
    let cleanupSecondFrame: () => void = () => undefined;
    const firstFrame = window.requestAnimationFrame(() => {
      const secondFrame = window.requestAnimationFrame(() => {
        row.dataset.consoleStoryLayoutSignature = layoutSignature;
        row.classList.add(CONSOLE_STORY_ROW_LAYOUT_READY_CLASS);
      });
      cleanupSecondFrame = () => window.cancelAnimationFrame(secondFrame);
    });
    return () => {
      window.cancelAnimationFrame(firstFrame);
      cleanupSecondFrame();
    };
  }, [layoutSignature]);

  return rowRef;
};
