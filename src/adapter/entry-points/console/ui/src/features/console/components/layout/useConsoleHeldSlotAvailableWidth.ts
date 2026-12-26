import { type RefObject, useLayoutEffect } from 'react';

export const HELD_SLOT_EDGE_GAP_PX = 4;
export const HELD_SLOT_TIGHT_WIDTH_PX = 100;
export const HELD_SLOT_NARROW_WIDTH_PX = 80;

export const HELD_SLOT_AVAILABLE_WIDTH_PROPERTY = '--held-slot-available-width';
export const HELD_SLOT_TAB_ROW_RESERVED_WIDTH_PROPERTY =
  '--held-slot-tab-row-reserved-width';
export const HELD_SLOT_TAB_ROW_TOP_PROPERTY = '--held-slot-tab-row-top';
export const HELD_SLOT_TOP_ROW_RIGHT_PROPERTY = '--held-slot-top-row-right';

export const measureHeldSlotAvailableWidthPx = (bar: HTMLElement): number => {
  const barBox = bar.getBoundingClientRect();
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

export const applyHeldSlotAvailableWidth = (bar: HTMLElement): void => {
  const heldSlot = bar.querySelector<HTMLElement>('.console-tab-held-slot');
  const tabBar = bar.parentElement?.parentElement;
  const tabRow = tabBar?.querySelector<HTMLElement>('.console-tabbar-bottom');
  if (bar.getBoundingClientRect().width === 0) {
    bar.style.removeProperty(HELD_SLOT_AVAILABLE_WIDTH_PROPERTY);
    bar.style.removeProperty(HELD_SLOT_TAB_ROW_RESERVED_WIDTH_PROPERTY);
    bar.style.removeProperty(HELD_SLOT_TAB_ROW_TOP_PROPERTY);
    bar.style.removeProperty(HELD_SLOT_TOP_ROW_RIGHT_PROPERTY);
    tabBar?.style.removeProperty(HELD_SLOT_TAB_ROW_RESERVED_WIDTH_PROPERTY);
    tabRow?.style.removeProperty(HELD_SLOT_TAB_ROW_RESERVED_WIDTH_PROPERTY);
    tabRow?.style.removeProperty('border-right');
    delete bar.dataset.heldSlotTight;
    delete bar.dataset.heldSlotNarrow;
    delete bar.dataset.heldSlotPlacement;
    return;
  }
  const barBox = bar.getBoundingClientRect();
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
  const selector = bar.querySelector<HTMLElement>(
    '.console-tab-version-selector',
  );
  const selectorBox = selector?.getBoundingClientRect();
  const topRowRight =
    selectorBox !== undefined && selectorBox.width > 0
      ? barBox.right - selectorBox.left + HELD_SLOT_EDGE_GAP_PX
      : HELD_SLOT_EDGE_GAP_PX;
  bar.style.setProperty(HELD_SLOT_TOP_ROW_RIGHT_PROPERTY, `${topRowRight}px`);
  if (tabBar !== null && tabBar !== undefined) {
    const tabBarBox = tabBar.getBoundingClientRect();
    bar.style.setProperty(
      HELD_SLOT_TAB_ROW_TOP_PROPERTY,
      `${barBox.bottom - tabBarBox.top}px`,
    );
  }
  if (heldSlot === null) {
    bar.style.removeProperty(HELD_SLOT_TAB_ROW_RESERVED_WIDTH_PROPERTY);
    bar.style.removeProperty(HELD_SLOT_TAB_ROW_TOP_PROPERTY);
    bar.style.removeProperty(HELD_SLOT_TOP_ROW_RIGHT_PROPERTY);
    tabBar?.style.removeProperty(HELD_SLOT_TAB_ROW_RESERVED_WIDTH_PROPERTY);
    tabRow?.style.removeProperty(HELD_SLOT_TAB_ROW_RESERVED_WIDTH_PROPERTY);
    tabRow?.style.removeProperty('border-right');
    delete bar.dataset.heldSlotPlacement;
    return;
  }
  const placement = width < HELD_SLOT_TIGHT_WIDTH_PX ? 'tab-row' : 'top-row';
  bar.dataset.heldSlotPlacement = placement;
  if (placement === 'tab-row') {
    const heldSlotBox = heldSlot.getBoundingClientRect();
    const reservedWidth = `${Math.max(
      0,
      heldSlotBox.width + HELD_SLOT_EDGE_GAP_PX,
    )}px`;
    tabBar?.style.setProperty(
      HELD_SLOT_TAB_ROW_RESERVED_WIDTH_PROPERTY,
      reservedWidth,
    );
    tabRow?.style.setProperty(
      HELD_SLOT_TAB_ROW_RESERVED_WIDTH_PROPERTY,
      reservedWidth,
    );
    tabRow?.style.setProperty('border-right', `${reservedWidth} solid #161b22`);
  } else {
    tabBar?.style.removeProperty(HELD_SLOT_TAB_ROW_RESERVED_WIDTH_PROPERTY);
    tabRow?.style.removeProperty(HELD_SLOT_TAB_ROW_RESERVED_WIDTH_PROPERTY);
    tabRow?.style.removeProperty('border-right');
  }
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
        bar.style.removeProperty(HELD_SLOT_TAB_ROW_RESERVED_WIDTH_PROPERTY);
        bar.style.removeProperty(HELD_SLOT_TAB_ROW_TOP_PROPERTY);
        bar.style.removeProperty(HELD_SLOT_TOP_ROW_RIGHT_PROPERTY);
        bar.parentElement?.style.removeProperty(
          HELD_SLOT_TAB_ROW_RESERVED_WIDTH_PROPERTY,
        );
        bar.parentElement
          ?.querySelector<HTMLElement>('.console-tabbar-bottom')
          ?.style.removeProperty(HELD_SLOT_TAB_ROW_RESERVED_WIDTH_PROPERTY);
        bar.parentElement
          ?.querySelector<HTMLElement>('.console-tabbar-bottom')
          ?.style.removeProperty('border-right');
        delete bar.dataset.heldSlotTight;
        delete bar.dataset.heldSlotNarrow;
        delete bar.dataset.heldSlotPlacement;
      }
    };
    apply();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(apply);
    observer.observe(bar);
    const heldSlot = bar.querySelector<HTMLElement>('.console-tab-held-slot');
    if (heldSlot !== null) observer.observe(heldSlot);
    return () => observer.disconnect();
  });
};
