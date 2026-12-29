import { render, screen, waitFor } from '@testing-library/react';
import { useMermaidFrameDocument } from '../../hooks/useMermaidFrameDocument';
import { resetMermaidFrameDocumentLoaderForTest } from '../../lib/mermaidFrameDocumentLoader';
import { ConsoleMermaidFrame } from './ConsoleMermaidFrame';
import { buildMermaidFrameReceiverDocument } from '../../../../../../mermaidFrameInlineDocument';

const javascriptResponse = (body: string): Response => {
  const response = new Response(body);
  Object.assign(response, {
    ok: true,
    headers: new Headers({ 'content-type': 'text/javascript' }),
  });
  return response;
};

const FrameWithLoadedDocument = ({ frameSource }: { frameSource?: string }) => {
  const frameDocument = useMermaidFrameDocument();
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

  it('mounts only the resolved document and keeps its iframe element', async () => {
    let resolveFetch: (response: Response) => void = () => undefined;
    globalThis.fetch = jest.fn(
      () =>
        new Promise<Response>((resolve) => {
          resolveFetch = resolve;
        }),
    );

    const rendered = renderFrame();
    expect(screen.queryByTitle('Mermaid diagram')).toBeNull();

    resolveFetch(javascriptResponse('window.frameScriptRan = true;'));

    await waitFor(() => {
      expect(getFrame().getAttribute('srcdoc')).toContain(
        buildMermaidFrameReceiverDocument(),
      );
      expect(getFrame().getAttribute('srcdoc')).not.toContain(
        'window.frameScriptRan = true;',
      );
    });
    const frame = getFrame();
    expect(getFrame().getAttribute('src')).toBeNull();
    expect(getFrame().getAttribute('sandbox')).toBe('allow-scripts');

    rendered.rerender(<FrameWithLoadedDocument />);
    expect(getFrame()).toBe(frame);
  });

  it('keeps loading the frame from the network when the script cannot be fetched', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    globalThis.fetch = jest.fn(() => Promise.reject(new Error('offline')));

    renderFrame();
    expect(screen.queryByTitle('Mermaid diagram')).toBeNull();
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
        frameDocument={{
          status: 'ready',
          document: '<html></html>',
          script: 'window.frameScriptRan = true;',
        }}
      />,
    );

    expect(getFrame().getAttribute('src')).toBe('data:text/html,mock');
    expect(getFrame().getAttribute('srcdoc')).toBeNull();
  });
});
