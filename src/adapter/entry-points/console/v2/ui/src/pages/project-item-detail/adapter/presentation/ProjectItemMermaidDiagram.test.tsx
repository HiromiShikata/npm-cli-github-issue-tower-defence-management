/** @vitest-environment jsdom */

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ProjectItemMermaidDiagram } from './ProjectItemMermaidDiagram';

const mermaid = vi.hoisted(() => ({
  initialize: vi.fn(),
  render: vi.fn(),
}));

vi.mock('mermaid', () => ({ default: mermaid }));

const flush = async (): Promise<void> => {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
};

describe('ProjectItemMermaidDiagram', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    mermaid.initialize.mockReset();
    mermaid.render.mockReset();
    mermaid.render.mockResolvedValue({
      svg: '<svg width="10"><script>alert(1)</script><g onclick="alert(2)"><rect width="10" height="5"/></g></svg>',
    });
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it('renders Mermaid in the isolated frame without inserting SVG into the page', async () => {
    await act(async () => {
      root.render(<ProjectItemMermaidDiagram code={'graph TD\nA-->B'} />);
    });
    await flush();
    const frame = container.querySelector<HTMLIFrameElement>(
      'iframe.console-mermaid-frame',
    );
    expect(frame).not.toBeNull();
    expect(frame?.getAttribute('src')).toBe('/mermaid-frame.html');
    expect(frame?.getAttribute('sandbox')).toBe('allow-scripts');
    expect(container.querySelector('svg')).toBeNull();
  });

  it('shows the enlarged screen, zooms, and closes with Escape', async () => {
    await act(async () => {
      root.render(<ProjectItemMermaidDiagram code={'graph TD\nA-->B'} />);
    });
    await flush();
    const enlarge = Array.from(container.querySelectorAll('button')).find(
      (button) => button.textContent === 'Enlarge diagram',
    );
    await act(async () => {
      enlarge?.click();
    });
    const dialog = container.querySelector(
      '[role="dialog"][aria-label="Enlarged diagram"]',
    );
    expect(dialog).not.toBeNull();
    const zoomIn = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Zoom in"]',
    );
    await act(async () => {
      zoomIn?.click();
    });
    expect(
      container.querySelector('.console-mermaid-modal-scale')?.textContent,
    ).toBe('150%');
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    });
    expect(container.querySelector('[role="dialog"]')).toBeNull();
  });

  it('shows the source with an alert when Mermaid rejects it', async () => {
    mermaid.render.mockRejectedValue(new Error('Parse error'));
    await act(async () => {
      root.render(<ProjectItemMermaidDiagram code="not a diagram" />);
    });
    await flush();
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(
      'Diagram could not be rendered.',
    );
    expect(container.querySelector('pre > code')?.textContent).toBe(
      'not a diagram',
    );
  });
});
