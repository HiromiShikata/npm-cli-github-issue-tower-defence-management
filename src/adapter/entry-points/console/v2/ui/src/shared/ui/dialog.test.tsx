/** @vitest-environment jsdom */

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Dialog, DialogContent, DialogTitle } from './dialog';

describe('Dialog', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  const renderOpenDialog = (onOpenChange = vi.fn()) => {
    root.render(
      <Dialog open onOpenChange={onOpenChange}>
        <DialogContent>
          <DialogTitle>Dialog title</DialogTitle>
          Dialog content
        </DialogContent>
      </Dialog>,
    );
    return onOpenChange;
  };

  it('does not add a style element while open', async () => {
    const styleElementsBeforeOpen = document.querySelectorAll('style').length;
    renderOpenDialog();
    await act(async () => undefined);

    expect(document.querySelectorAll('style').length).toBe(
      styleElementsBeforeOpen,
    );
  });

  it('renders content and an overlay while open', async () => {
    renderOpenDialog();
    await act(async () => undefined);

    expect(
      document.body.querySelector('[role="dialog"]')?.textContent,
    ).toContain('Dialog content');
    expect(document.body.querySelector('[data-state="open"]')).not.toBeNull();
  });

  it('closes when Escape is pressed', async () => {
    const onOpenChange = renderOpenDialog();
    await act(async () => undefined);

    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    });

    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('closes when the overlay receives pointerdown and click', async () => {
    const onOpenChange = renderOpenDialog();
    await act(async () => undefined);
    const overlay = document.body.querySelector<HTMLElement>(
      '[data-state="open"]',
    );
    expect(overlay).not.toBeNull();

    await act(async () => {
      overlay?.dispatchEvent(
        new PointerEvent('pointerdown', { bubbles: true }),
      );
      overlay?.click();
    });

    expect(onOpenChange).toHaveBeenCalledWith(false);
  });
});
