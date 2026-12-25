import { useEffect, useRef, useState } from 'react';

const CONSOLE_LIST_INITIAL_ROW_COUNT = 12;

export const useConsoleProgressiveListRows = <Row>(rows: Row[]): Row[] => {
  const initialRowCount = Math.min(rows.length, CONSOLE_LIST_INITIAL_ROW_COUNT);
  const [visibleRowCount, setVisibleRowCount] = useState(initialRowCount);
  const previousRowsReference = useRef(rows);
  const previousRowsLength = useRef(rows.length);
  const completeRowsReference = useRef<Row[] | null>(
    rows.length <= initialRowCount ? rows : null,
  );
  const rowsChanged = previousRowsReference.current !== rows;
  const rowsWereEmpty = previousRowsLength.current === 0;

  if (rowsChanged) {
    const previousRowsWereComplete =
      visibleRowCount >= previousRowsLength.current ||
      completeRowsReference.current === previousRowsReference.current;

    previousRowsReference.current = rows;
    previousRowsLength.current = rows.length;
    if (previousRowsWereComplete) {
      completeRowsReference.current = rows;
    }
  }

  const renderedRowCount =
    completeRowsReference.current === rows
      ? rows.length
      : rowsChanged
        ? rowsWereEmpty || visibleRowCount === 0
          ? initialRowCount
          : rows.length
        : visibleRowCount;

  useEffect(() => {
    if (visibleRowCount >= rows.length) {
      return;
    }

    let animationFrameId: number | null = null;
    let timerId: number | null = null;
    const scheduleExpansion = () => {
      timerId = window.setTimeout(() => {
        completeRowsReference.current = rows;
        setVisibleRowCount(rows.length);
      }, 0);
    };

    if (document.visibilityState === 'hidden') {
      scheduleExpansion();
    } else {
      animationFrameId = window.requestAnimationFrame(scheduleExpansion);
    }

    return () => {
      if (animationFrameId !== null) {
        window.cancelAnimationFrame(animationFrameId);
      }
      if (timerId !== null) {
        window.clearTimeout(timerId);
      }
    };
  }, [rows, visibleRowCount]);

  return rows.slice(0, renderedRowCount);
};
