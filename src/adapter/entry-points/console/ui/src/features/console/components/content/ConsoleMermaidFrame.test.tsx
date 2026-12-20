import { act, fireEvent, render, screen } from '@testing-library/react';
import {
  ConsoleMermaidFrame,
  type ConsoleMermaidFrameProps,
  MERMAID_FRAME_RESPONSE_TIMEOUT_MS,
} from './ConsoleMermaidFrame';

const FRAME_DOCUMENT = '<!doctype html><html><body></body></html>';
const loadFrameDocument = (): Promise<string> =>
  Promise.resolve(FRAME_DOCUMENT);

const renderFrame = async (
  props: Partial<ConsoleMermaidFrameProps> = {},
): Promise<ReturnType<typeof render>> => {
  let result: ReturnType<typeof render> | undefined;
  await act(async () => {
    result = render(
      <ConsoleMermaidFrame
        code="graph TD; A-->B;"
        fillWidth={false}
        loadFrameDocument={loadFrameDocument}
        {...props}
      />,
    );
  });
  if (result === undefined) {
    throw new Error('render did not run');
  }
  return result;
};

const getFrame = (): HTMLIFrameElement =>
  screen.getByTitle('Mermaid diagram') as HTMLIFrameElement;

const loadFrame = (): Window => {
  const frame = getFrame();
  fireEvent.load(frame);
  const frameWindow = frame.contentWindow;
  if (frameWindow === null) {
    throw new Error('frame has no window');
  }
  return frameWindow;
};

const respondFromFrame = (frameWindow: Window, data: unknown): void => {
  act(() => {
    window.dispatchEvent(
      new MessageEvent('message', { data, source: frameWindow }),
    );
  });
};

describe('ConsoleMermaidFrame', () => {
  it('loads the Mermaid frame document in a scripts-only sandbox', async () => {
    await renderFrame();
    const frame = getFrame();
    expect(frame.getAttribute('srcdoc')).toBe(FRAME_DOCUMENT);
    expect(frame.getAttribute('src')).toBeNull();
    expect(frame.getAttribute('sandbox')).toBe('allow-scripts');
  });

  it('sends the diagram to the frame only after its document has loaded', async () => {
    const postMessage = jest.fn();
    const contentWindow = jest
      .spyOn(HTMLIFrameElement.prototype, 'contentWindow', 'get')
      .mockReturnValue({ postMessage } as unknown as Window);
    let resolveDocument: (frameDocument: string) => void = () => undefined;
    try {
      await renderFrame({
        loadFrameDocument: () =>
          new Promise((resolve) => {
            resolveDocument = resolve;
          }),
      });
      expect(screen.queryByTitle('Mermaid diagram')).toBeNull();
      expect(postMessage).not.toHaveBeenCalled();
      await act(async () => {
        resolveDocument(FRAME_DOCUMENT);
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      expect(postMessage).toHaveBeenCalledWith(
        {
          type: 'render',
          requestId: 1,
          code: 'graph TD; A-->B;',
          fillWidth: false,
        },
        '*',
      );
    } finally {
      contentWindow.mockRestore();
    }
  });

  it('sizes the frame to the height the frame reports and hides the loading note', async () => {
    await renderFrame();
    const frameWindow = loadFrame();
    expect(screen.getByText('Rendering diagram...')).toBeInTheDocument();
    respondFromFrame(frameWindow, {
      type: 'size',
      requestId: 1,
      height: 260,
    });
    expect(getFrame().style.height).toBe('260px');
    expect(screen.queryByText('Rendering diagram...')).toBeNull();
  });

  it('shows the error message and the source when the frame reports a failure', async () => {
    await renderFrame({ code: 'bad diagram' });
    const frameWindow = loadFrame();
    respondFromFrame(frameWindow, {
      type: 'failed',
      requestId: 1,
      message: 'parse error',
    });
    expect(
      screen.getByText(/Mermaid render error: parse error/),
    ).toBeInTheDocument();
    expect(screen.getByText('bad diagram')).toBeInTheDocument();
  });

  it('ignores a report that does not come from its own frame', async () => {
    await renderFrame();
    loadFrame();
    respondFromFrame(window, { type: 'size', requestId: 1, height: 300 });
    expect(screen.getByText('Rendering diagram...')).toBeInTheDocument();
    expect(getFrame().style.height).toBe('0px');
  });

  it('ignores a stale report for a diagram that has since changed', async () => {
    const { rerender } = await renderFrame();
    const frameWindow = loadFrame();
    rerender(
      <ConsoleMermaidFrame
        code="graph TD; C-->D;"
        fillWidth={false}
        loadFrameDocument={loadFrameDocument}
      />,
    );
    respondFromFrame(frameWindow, { type: 'size', requestId: 1, height: 300 });
    expect(screen.getByText('Rendering diagram...')).toBeInTheDocument();
    respondFromFrame(frameWindow, { type: 'size', requestId: 2, height: 310 });
    expect(getFrame().style.height).toBe('310px');
  });

  it('asks the frame to render again when the code changes after loading', async () => {
    const { rerender } = await renderFrame();
    const frameWindow = loadFrame();
    const postMessage = jest
      .spyOn(frameWindow, 'postMessage')
      .mockImplementation(() => undefined);
    rerender(
      <ConsoleMermaidFrame
        code="graph TD; C-->D;"
        fillWidth
        loadFrameDocument={loadFrameDocument}
      />,
    );
    expect(postMessage).toHaveBeenCalledWith(
      {
        type: 'render',
        requestId: 2,
        code: 'graph TD; C-->D;',
        fillWidth: true,
      },
      '*',
    );
  });

  it('shows the source with an error when the frame does not answer in time', async () => {
    jest.useFakeTimers();
    try {
      await renderFrame();
      loadFrame();
      expect(screen.getByText('Rendering diagram...')).toBeInTheDocument();
      act(() => {
        jest.advanceTimersByTime(MERMAID_FRAME_RESPONSE_TIMEOUT_MS);
      });
      expect(
        screen.getByText(/Mermaid render error: Mermaid frame did not respond/),
      ).toBeInTheDocument();
      expect(screen.getByText('graph TD; A-->B;')).toBeInTheDocument();
      expect(screen.queryByText('Rendering diagram...')).toBeNull();
    } finally {
      jest.useRealTimers();
    }
  });

  it('keeps a diagram that answered in time and does not fail it later', async () => {
    jest.useFakeTimers();
    try {
      await renderFrame();
      const frameWindow = loadFrame();
      respondFromFrame(frameWindow, {
        type: 'size',
        requestId: 1,
        height: 200,
      });
      act(() => {
        jest.advanceTimersByTime(MERMAID_FRAME_RESPONSE_TIMEOUT_MS * 2);
      });
      expect(getFrame().style.height).toBe('200px');
      expect(screen.queryByText(/did not respond/)).toBeNull();
    } finally {
      jest.useRealTimers();
    }
  });

  it('loads the frame document from the source it is given', async () => {
    const loadFromSource = jest.fn().mockResolvedValue('<p>from source</p>');
    await renderFrame({
      frameSource: 'data:text/html,mock',
      loadFrameDocument: loadFromSource,
    });
    expect(loadFromSource).toHaveBeenCalledWith('data:text/html,mock');
    expect(getFrame().getAttribute('srcdoc')).toBe('<p>from source</p>');
  });

  it('shows the source with an error when the frame document cannot be loaded', async () => {
    await renderFrame({
      loadFrameDocument: () => Promise.reject(new Error('HTTP 404 for /x')),
    });
    expect(
      screen.getByText(
        /Mermaid render error: Mermaid frame could not be loaded: HTTP 404 for \/x/,
      ),
    ).toBeInTheDocument();
    expect(screen.getByText('graph TD; A-->B;')).toBeInTheDocument();
    expect(screen.queryByTitle('Mermaid diagram')).toBeNull();
  });

  it('shows the source with an error when the frame never finishes loading', async () => {
    jest.useFakeTimers();
    try {
      await renderFrame();
      expect(screen.getByText('Rendering diagram...')).toBeInTheDocument();
      act(() => {
        jest.advanceTimersByTime(MERMAID_FRAME_RESPONSE_TIMEOUT_MS);
      });
      expect(
        screen.getByText(/Mermaid render error: Mermaid frame did not respond/),
      ).toBeInTheDocument();
      expect(screen.getByText('graph TD; A-->B;')).toBeInTheDocument();
    } finally {
      jest.useRealTimers();
    }
  });
});
