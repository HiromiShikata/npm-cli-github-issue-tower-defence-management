/** @vitest-environment jsdom */

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ProjectItemMermaidDiagram } from './ProjectItemMermaidDiagram';

const flush = async (): Promise<void> => {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
};

describe('ProjectItemMermaidDiagram', () => {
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

  it('keeps the Mermaid frame unreachable by keyboard and mouse inline and enlarged', async () => {
    await act(async () => {
      root.render(<ProjectItemMermaidDiagram code={'graph TD\nA-->B'} />);
    });
    await flush();
    const frame = container.querySelector<HTMLIFrameElement>(
      'iframe.console-mermaid-frame',
    );
    expect(frame?.getAttribute('tabindex')).toBe('-1');
    expect(frame?.style.pointerEvents).toBe('none');

    await act(async () => {
      container
        .querySelector<HTMLButtonElement>('button.console-mermaid-enlarge')
        ?.click();
    });
    expect(frame?.getAttribute('tabindex')).toBe('-1');
    expect(frame?.style.pointerEvents).toBe('none');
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

  it('uses natural width inline and fill width only while enlarged', async () => {
    const postMessage = vi.fn();
    await act(async () => {
      root.render(<ProjectItemMermaidDiagram code={'graph TD\nA-->B'} />);
    });
    await flush();
    const loadFrame = async () => {
      const frame = container.querySelector<HTMLIFrameElement>(
        'iframe.console-mermaid-frame',
      );
      expect(frame).not.toBeNull();
      Object.defineProperty(frame, 'contentWindow', {
        configurable: true,
        value: { postMessage },
      });
      await act(async () => {
        frame?.dispatchEvent(new Event('load'));
      });
      await flush();
    };
    await loadFrame();
    expect(postMessage).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ fillWidth: false }),
      '*',
    );

    await act(async () => {
      container
        .querySelector<HTMLButtonElement>('button.console-mermaid-enlarge')
        ?.click();
    });
    await loadFrame();
    expect(postMessage).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ fillWidth: true }),
      '*',
    );

    await act(async () => {
      container
        .querySelector<HTMLButtonElement>(
          'button[aria-label="Close enlarged diagram"]',
        )
        ?.click();
    });
    await loadFrame();
    expect(postMessage).toHaveBeenNthCalledWith(
      3,
      expect.objectContaining({ fillWidth: false }),
      '*',
    );
  });

  it('shows the source with an alert when Mermaid rejects it', async () => {
    const postMessage = vi.fn();
    await act(async () => {
      root.render(<ProjectItemMermaidDiagram code="not a diagram" />);
    });
    const frame = container.querySelector<HTMLIFrameElement>(
      'iframe.console-mermaid-frame',
    );
    expect(frame).not.toBeNull();
    Object.defineProperty(frame, 'contentWindow', {
      configurable: true,
      value: { postMessage },
    });
    await act(async () => {
      frame?.dispatchEvent(new Event('load'));
    });
    const renderRequest = postMessage.mock.calls[0]?.[0];
    expect(renderRequest).toMatchObject({
      type: 'render',
      code: 'not a diagram',
      fillWidth: false,
    });
    await act(async () => {
      window.dispatchEvent(
        new MessageEvent('message', {
          source: frame?.contentWindow,
          data: {
            type: 'failed',
            requestId: renderRequest.requestId,
            message: 'Parse error',
          },
        }),
      );
    });
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(
      'Diagram could not be rendered.',
    );
    expect(container.querySelector('pre > code')?.textContent).toBe(
      'not a diagram',
    );
  });
});
