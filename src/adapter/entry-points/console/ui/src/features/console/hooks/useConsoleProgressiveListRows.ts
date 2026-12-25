import { useEffect, useRef, useState } from 'react';

const CONSOLE_LIST_INITIAL_ROW_COUNT = 12;

export const useConsoleProgressiveListRows = <Row,>(rows: Row[]): Row[] => {
  const initialRowCount = Math.min(
    rows.length,
    CONSOLE_LIST_INITIAL_ROW_COUNT,
  );
  const [visibleRowCount, setVisibleRowCount] = useState(initialRowCount);
  const previousRowsReference = useRef(rows);
  const previousRowsLength = useRef(rows.length);
  const rowsChanged = previousRowsReference.current !== rows;
  const rowsWereEmpty = previousRowsLength.current === 0;

  if (rowsChanged) {
    previousRowsReference.current = rows;
    previousRowsLength.current = rows.length;
  }

  const renderedRowCount = rowsChanged
    ? rowsWereEmpty || visibleRowCount === 0
      ? initialRowCount
      : rows.length
    : visibleRowCount;

  useEffect(() => {
    if (visibleRowCount >= rows.length) {
      return;
    }

    const timerId = window.setTimeout(() => {
      setVisibleRowCount(rows.length);
    }, 0);
    return () => window.clearTimeout(timerId);
  }, [rows, visibleRowCount]);

  return rows.slice(0, renderedRowCount);
};
