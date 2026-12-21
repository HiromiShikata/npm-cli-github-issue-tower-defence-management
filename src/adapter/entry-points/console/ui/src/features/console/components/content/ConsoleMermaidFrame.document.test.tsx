import { render, waitFor } from '@testing-library/react';
import { useEffect } from 'react';
import { useMermaidFrameDocument } from '../../hooks/useMermaidFrameDocument';
import {
  loadMermaidFrameDocument,
  resetMermaidFrameDocumentLoaderForTest,
} from '../../lib/mermaidFrameDocumentLoader';
import { ConsoleMermaidFrame } from './ConsoleMermaidFrame';

const FrameWithLoadedDocument = ({ frameSource }: { frameSource?: string }) => {
  const frameDocument = useMermaidFrameDocument();
  useEffect(() => {
    void loadMermaidFrameDocument();
  }, []);
  return (
    <ConsoleMermaidFrame
      code="graph TD; A-->B;"
      fillWidth={false}
      frameSource={frameSource}
      frameDocument={frameDocument}
    />
  );
};

const renderFrame = (frameSource?: string) =>
  render(<FrameWithLoadedDocument frameSource={frameSource} />);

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
        headers: new Headers({ 'content-type': 'text/javascript' }),
        text: () => Promise.resolve('window.frameScriptRan = true;'),
      } as Response),
    );

    renderFrame();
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

    renderFrame();
    await waitFor(() => {
      expect(warn).toHaveBeenCalled();
    });

    expect(getFrame().getAttribute('src')).toBe('/mermaid-frame.html');
    expect(getFrame().getAttribute('srcdoc')).toBeNull();
    warn.mockRestore();
  });

  it('keeps a custom frame source even when a frame document is provided', () => {
    render(
      <ConsoleMermaidFrame
        code="graph TD; A-->B;"
        fillWidth={false}
        frameSource="data:text/html,mock"
        frameDocument="<html></html>"
      />,
    );

    expect(getFrame().getAttribute('src')).toBe('data:text/html,mock');
    expect(getFrame().getAttribute('srcdoc')).toBeNull();
  });
});
