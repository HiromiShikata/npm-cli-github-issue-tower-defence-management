import type { RefObject } from 'react';
import { useLayoutEffect, useRef, useSyncExternalStore } from 'react';

const CONSOLE_STORY_ROW_LAYOUT_READY_CLASS =
  'console-story-list-row--layout-ready';

export const useConsoleStoryRowLayoutReady = (
  layoutSignature: string,
): RefObject<HTMLLIElement | null> => {
  const rowRef = useRef<HTMLLIElement>(null);
  const resizeVersionRef = useRef(0);
  const viewportWidth = useSyncExternalStore(
    (onStoreChange) => {
      const handleResize = (): void => {
        resizeVersionRef.current += 1;
        const row = rowRef.current;
        if (row !== null) {
          delete row.dataset.consoleStoryLayoutSignature;
          row.classList.remove(CONSOLE_STORY_ROW_LAYOUT_READY_CLASS);
        }
        onStoreChange();
      };
      window.addEventListener('resize', handleResize);
      return () => window.removeEventListener('resize', handleResize);
    },
    () => `${window.innerWidth}:${resizeVersionRef.current}`,
    () => '0:0',
  );
  const effectiveLayoutSignature = `${layoutSignature}:${viewportWidth}`;

  useLayoutEffect(() => {
    const row = rowRef.current;
    if (row === null) return;
    if (row.dataset.consoleStoryLayoutSignature === effectiveLayoutSignature)
      return;
    delete row.dataset.consoleStoryLayoutSignature;
    row.classList.remove(CONSOLE_STORY_ROW_LAYOUT_READY_CLASS);
    let cleanupSecondFrame: () => void = () => undefined;
    const firstFrame = window.requestAnimationFrame(() => {
      const secondFrame = window.requestAnimationFrame(() => {
        row.dataset.consoleStoryLayoutSignature = effectiveLayoutSignature;
        row.classList.add(CONSOLE_STORY_ROW_LAYOUT_READY_CLASS);
      });
      cleanupSecondFrame = () => window.cancelAnimationFrame(secondFrame);
    });
    return () => {
      window.cancelAnimationFrame(firstFrame);
      cleanupSecondFrame();
    };
  }, [effectiveLayoutSignature]);

  return rowRef;
};
