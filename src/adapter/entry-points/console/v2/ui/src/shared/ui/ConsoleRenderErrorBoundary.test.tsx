/** @vitest-environment jsdom */
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';
import { ConsoleRenderErrorBoundary } from './ConsoleRenderErrorBoundary';

describe('ConsoleRenderErrorBoundary', () => {
  it('shows recovery, logs the render error, preserves healthy children, and forwards clicks', () => {
    const onOpenV1 = vi.fn();
    const onReload = vi.fn();
    const consoleError = vi
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);

    act(() => {
      root.render(
        <ConsoleRenderErrorBoundary onOpenV1={onOpenV1} onReload={onReload}>
          <div>healthy child</div>
        </ConsoleRenderErrorBoundary>,
      );
    });
    expect(container.textContent).toContain('healthy child');

    act(() => {
      root.render(
        <ConsoleRenderErrorBoundary onOpenV1={onOpenV1} onReload={onReload}>
          <ThrowingChild />
        </ConsoleRenderErrorBoundary>,
      );
    });
    expect(container.textContent).toContain('Open V1');
    expect(container.textContent).toContain('Reload');
    expect(consoleError).toHaveBeenCalledWith(
      expect.any(Error),
      expect.any(String),
    );

    act(() => {
      container.querySelector('button')?.click();
    });
    expect(onOpenV1).toHaveBeenCalledOnce();
    act(() => root.unmount());
    container.remove();
    consoleError.mockRestore();
  });
});

const ThrowingChild = (): never => {
  throw new Error('render failed');
};
