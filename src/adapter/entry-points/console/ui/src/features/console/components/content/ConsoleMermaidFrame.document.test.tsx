import { render, waitFor } from '@testing-library/react';
import { resetMermaidFrameDocumentLoaderForTest } from '../../lib/mermaidFrameDocumentLoader';
import { ConsoleMermaidFrame } from './ConsoleMermaidFrame';

const getFrame = (): HTMLIFrameElement => {
  const frame = document.querySelector('iframe[title="Mermaid diagram"]');
  if (!(frame instanceof HTMLIFrameElement)) {
    throw new Error('Mermaid frame not rendered');
  }
  return frame;
};

describe('ConsoleMermaidFrame frame document', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    resetMermaidFrameDocumentLoaderForTest();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it('switches to a document built from the cached frame script, still in the scripts-only sandbox', async () => {
    globalThis.fetch = jest.fn(() =>
      Promise.resolve({
        ok: true,
        text: () => Promise.resolve('window.frameScriptRan = true;'),
      } as Response),
    );

    render(<ConsoleMermaidFrame code="graph TD; A-->B;" fillWidth={false} />);
    expect(getFrame().getAttribute('src')).toBe('/mermaid-frame.html');

    await waitFor(() => {
      expect(getFrame().getAttribute('srcdoc')).toContain(
        '<script>window.frameScriptRan = true;</script>',
      );
    });
    expect(getFrame().getAttribute('src')).toBeNull();
    expect(getFrame().getAttribute('sandbox')).toBe('allow-scripts');
  });

  it('keeps loading the frame from the network when the script cannot be fetched', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    globalThis.fetch = jest.fn(() => Promise.reject(new Error('offline')));

    render(<ConsoleMermaidFrame code="graph TD; A-->B;" fillWidth={false} />);
    await waitFor(() => {
      expect(warn).toHaveBeenCalled();
    });

    expect(getFrame().getAttribute('src')).toBe('/mermaid-frame.html');
    expect(getFrame().getAttribute('srcdoc')).toBeNull();
    warn.mockRestore();
  });

  it('does not fetch the script for a custom frame source', () => {
    globalThis.fetch = jest.fn();

    render(
      <ConsoleMermaidFrame
        code="graph TD; A-->B;"
        fillWidth={false}
        frameSource="data:text/html,mock"
      />,
    );

    expect(globalThis.fetch).not.toHaveBeenCalled();
    expect(getFrame().getAttribute('src')).toBe('data:text/html,mock');
  });
});
