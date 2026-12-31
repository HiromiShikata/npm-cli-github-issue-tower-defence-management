import { type RefObject, useLayoutEffect } from 'react';

export const HELD_SLOT_EDGE_GAP_PX = 4;
export const HELD_SLOT_TIGHT_WIDTH_PX = 100;
export const HELD_SLOT_NARROW_WIDTH_PX = 80;

export const HELD_SLOT_AVAILABLE_WIDTH_PROPERTY = '--held-slot-available-width';

const measureHeldSlotAvailableWidthPxFromBox = (
  bar: HTMLElement,
  barBox: DOMRect,
): number => {
  let clickableRight = barBox.left;
  let versionSelectorLeft = barBox.right;
  for (const control of bar.querySelectorAll<HTMLElement>('button, a')) {
    if (control.closest('.console-tab-held-slot') !== null) continue;
    const versionSelector = control.closest('.console-tab-version-selector');
    if (versionSelector !== null) {
      const selectorBox = versionSelector.getBoundingClientRect();
      if (selectorBox.width > 0 && selectorBox.height > 0) {
        versionSelectorLeft = Math.min(versionSelectorLeft, selectorBox.left);
      }
      continue;
    }
    const box = control.getBoundingClientRect();
    if (box.width === 0 || box.height === 0) continue;
    clickableRight = Math.max(clickableRight, box.right);
  }
  return Math.max(
    0,
    versionSelectorLeft -
      HELD_SLOT_EDGE_GAP_PX -
      clickableRight -
      HELD_SLOT_EDGE_GAP_PX,
  );
};

export const measureHeldSlotAvailableWidthPx = (bar: HTMLElement): number =>
  measureHeldSlotAvailableWidthPxFromBox(bar, bar.getBoundingClientRect());

export const applyHeldSlotAvailableWidth = (bar: HTMLElement): void => {
  const heldSlot = bar.querySelector<HTMLElement>('.console-tab-held-slot');
  const barBox = bar.getBoundingClientRect();
  if (barBox.width === 0) {
    bar.style.removeProperty(HELD_SLOT_AVAILABLE_WIDTH_PROPERTY);
    delete bar.dataset.heldSlotTight;
    delete bar.dataset.heldSlotNarrow;
    delete bar.dataset.heldSlotPlacement;
    return;
  }
  const width = measureHeldSlotAvailableWidthPxFromBox(bar, barBox);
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
  if (heldSlot === null) {
    delete bar.dataset.heldSlotPlacement;
    return;
  }
  bar.dataset.heldSlotPlacement =
    width < HELD_SLOT_TIGHT_WIDTH_PX ? 'tab-row' : 'top-row';
};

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
        delete bar.dataset.heldSlotPlacement;
      }
    };
    apply();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(apply);
    observer.observe(bar);
    return () => observer.disconnect();
  });
};
