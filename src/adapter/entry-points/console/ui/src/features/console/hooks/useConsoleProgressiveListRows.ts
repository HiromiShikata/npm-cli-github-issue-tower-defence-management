import { startTransition, useEffect, useState } from 'react';

const CONSOLE_LIST_INITIAL_ROW_COUNT = 12;

export const useConsoleProgressiveListRows = <Row>(rows: Row[]): Row[] => {
  const initialRowCount = Math.min(rows.length, CONSOLE_LIST_INITIAL_ROW_COUNT);
  const [isCompleted, setIsCompleted] = useState(
    rows.length > 0 && rows.length <= initialRowCount,
  );
  const renderedRowCount = isCompleted ? rows.length : initialRowCount;

  useEffect(() => {
    if (rows.length === 0) {
      if (isCompleted) {
        setIsCompleted(false);
      }
      return;
    }

    if (isCompleted) {
      return;
    }

    if (rows.length <= CONSOLE_LIST_INITIAL_ROW_COUNT) {
      setIsCompleted(true);
      return;
    }

    let animationFrameId: number | null = null;
    let timerId: number | null = null;
    const completeRows = () => {
      timerId = window.setTimeout(() => {
        startTransition(() => {
          setIsCompleted(true);
        });
      }, 0);
    };

    if (document.visibilityState === 'hidden') {
      completeRows();
    } else {
      animationFrameId = window.requestAnimationFrame(completeRows);
    }

    return () => {
      if (animationFrameId !== null) {
        window.cancelAnimationFrame(animationFrameId);
      }
      if (timerId !== null) {
        window.clearTimeout(timerId);
      }
    };
  }, [isCompleted, rows]);

  return rows.slice(0, renderedRowCount);
};
