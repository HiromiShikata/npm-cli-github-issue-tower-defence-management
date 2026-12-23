import { type RefObject, useLayoutEffect } from 'react';

export const HELD_SLOT_EDGE_GAP_PX = 4;
export const HELD_SLOT_TIGHT_WIDTH_PX = 100;
export const HELD_SLOT_NARROW_WIDTH_PX = 80;

export const HELD_SLOT_AVAILABLE_WIDTH_PROPERTY = '--held-slot-available-width';

// Width the held indicator may use: from the right edge of the rightmost
// clickable header control (outside the indicator itself) to the right edge of
// the top bar, minus the gap on both sides.
export const measureHeldSlotAvailableWidthPx = (bar: HTMLElement): number => {
  const barBox = bar.getBoundingClientRect();
  let clickableRight = barBox.left;
  for (const control of bar.querySelectorAll<HTMLElement>('button, a')) {
    if (control.closest('.console-tab-held-slot') !== null) continue;
    const box = control.getBoundingClientRect();
    if (box.width === 0 || box.height === 0) continue;
    clickableRight = Math.max(clickableRight, box.right);
  }
  return Math.max(
    0,
    barBox.right -
      HELD_SLOT_EDGE_GAP_PX -
      clickableRight -
      HELD_SLOT_EDGE_GAP_PX,
  );
};

export const applyHeldSlotAvailableWidth = (bar: HTMLElement): void => {
  if (bar.getBoundingClientRect().width === 0) {
    bar.style.removeProperty(HELD_SLOT_AVAILABLE_WIDTH_PROPERTY);
    delete bar.dataset.heldSlotTight;
    delete bar.dataset.heldSlotNarrow;
    return;
  }
  const width = measureHeldSlotAvailableWidthPx(bar);
  bar.style.setProperty(HELD_SLOT_AVAILABLE_WIDTH_PROPERTY, `${width}px`);
  if (width < HELD_SLOT_TIGHT_WIDTH_PX) {
    bar.dataset.heldSlotTight = 'true';
  } else {
    delete bar.dataset.heldSlotTight;
  }
  if (width < HELD_SLOT_NARROW_WIDTH_PX) {
    bar.dataset.heldSlotNarrow = 'true';
  } else {
    delete bar.dataset.heldSlotNarrow;
  }
};

// Keeps the held indicator inside the free part of the top header row. It
// measures the DOM only (layout geometry and ResizeObserver), with no data or
// API dependency, so the presentational header may use it.
export const useConsoleHeldSlotAvailableWidth = (
  barRef: RefObject<HTMLDivElement | null>,
  isHeldSlotShown: boolean,
): void => {
  useLayoutEffect(() => {
    const bar = barRef.current;
    if (bar === null) return undefined;
    const apply = () => {
      if (isHeldSlotShown) {
        applyHeldSlotAvailableWidth(bar);
      } else {
        bar.style.removeProperty(HELD_SLOT_AVAILABLE_WIDTH_PROPERTY);
        delete bar.dataset.heldSlotTight;
        delete bar.dataset.heldSlotNarrow;
      }
    };
    apply();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(apply);
    observer.observe(bar);
    return () => observer.disconnect();
  });
};
