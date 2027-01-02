/** @vitest-environment jsdom */

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Dialog, DialogContent, DialogTitle } from './dialog';

describe('Dialog', () => {
  let container: HTMLDivElement;
  let root: Root;
  let innerWidthDescriptor: PropertyDescriptor | undefined;
  let clientWidthDescriptor: PropertyDescriptor | undefined;

  beforeEach(() => {
    innerWidthDescriptor = Object.getOwnPropertyDescriptor(
      window,
      'innerWidth',
    );
    clientWidthDescriptor = Object.getOwnPropertyDescriptor(
      document.documentElement,
      'clientWidth',
    );
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    document.body.style.overflow = '';
    document.body.style.marginRight = '';
    if (innerWidthDescriptor) {
      Object.defineProperty(window, 'innerWidth', innerWidthDescriptor);
    } else {
      Reflect.deleteProperty(window, 'innerWidth');
    }
    if (clientWidthDescriptor) {
      Object.defineProperty(
        document.documentElement,
        'clientWidth',
        clientWidthDescriptor,
      );
    } else {
      Reflect.deleteProperty(document.documentElement, 'clientWidth');
    }
  });

  const setViewportWidths = (innerWidth: number, clientWidth: number) => {
    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      value: innerWidth,
    });
    Object.defineProperty(document.documentElement, 'clientWidth', {
      configurable: true,
      value: clientWidth,
    });
  };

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

  it('locks body scrolling without reserving width when there is no scrollbar gap', async () => {
    setViewportWidths(1280, 1280);

    renderOpenDialog();
    await act(async () => undefined);

    expect(document.body.style.overflow).toBe('hidden');
    expect(document.body.style.marginRight).toBe('');
  });

  it('compensates for the measured scrollbar gap before locking body scrolling', async () => {
    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      value: 1280,
    });
    Object.defineProperty(document.documentElement, 'clientWidth', {
      configurable: true,
      get: () => {
        expect(document.body.style.overflow).not.toBe('hidden');
        return 1265;
      },
    });

    renderOpenDialog();
    await act(async () => undefined);

    expect(document.body.style.overflow).toBe('hidden');
    expect(document.body.style.marginRight).toBe('15px');
  });

  it('restores the previous body inline styles when the dialog closes', async () => {
    setViewportWidths(1280, 1265);
    document.body.style.overflow = 'scroll';
    document.body.style.marginRight = '7px';

    root.render(
      <Dialog open onOpenChange={vi.fn()}>
        <DialogContent>
          <DialogTitle>Dialog title</DialogTitle>
          Dialog content
        </DialogContent>
      </Dialog>,
    );
    await act(async () => undefined);
    expect(document.body.style.overflow).toBe('hidden');
    expect(document.body.style.marginRight).toBe('15px');

    root.render(null);
    await act(async () => undefined);

    expect(document.body.style.overflow).toBe('scroll');
    expect(document.body.style.marginRight).toBe('7px');
  });

  it('keeps body scrolling locked until the last dialog closes', async () => {
    setViewportWidths(1280, 1265);

    const renderDialogs = (firstOpen: boolean, secondOpen: boolean) => {
      root.render(
        <>
          <Dialog open={firstOpen} onOpenChange={vi.fn()}>
            <DialogContent>
              <DialogTitle>First dialog</DialogTitle>
            </DialogContent>
          </Dialog>
          <Dialog open={secondOpen} onOpenChange={vi.fn()}>
            <DialogContent>
              <DialogTitle>Second dialog</DialogTitle>
            </DialogContent>
          </Dialog>
        </>,
      );
    };

    renderDialogs(true, true);
    await act(async () => undefined);
    expect(document.body.style.overflow).toBe('hidden');
    expect(document.body.style.marginRight).toBe('15px');

    renderDialogs(false, true);
    await act(async () => undefined);
    expect(document.body.style.overflow).toBe('hidden');
    expect(document.body.style.marginRight).toBe('15px');

    renderDialogs(false, false);
    await act(async () => undefined);
    expect(document.body.style.overflow).toBe('');
    expect(document.body.style.marginRight).toBe('');
  });

  it('locks body scrolling when a mounted closed dialog opens', async () => {
    setViewportWidths(1280, 1280);
    document.body.style.overflow = 'scroll';

    const renderDialog = (open: boolean) => {
      root.render(
        <Dialog open={open} onOpenChange={vi.fn()}>
          <DialogContent forceMount>
            <DialogTitle>Dialog title</DialogTitle>
            Dialog content
          </DialogContent>
        </Dialog>,
      );
    };

    renderDialog(false);
    await act(async () => undefined);
    expect(document.body.style.overflow).toBe('scroll');

    renderDialog(true);
    await act(async () => undefined);
    expect(document.body.style.overflow).toBe('hidden');

    renderDialog(false);
    await act(async () => undefined);
    expect(document.body.style.overflow).toBe('scroll');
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
