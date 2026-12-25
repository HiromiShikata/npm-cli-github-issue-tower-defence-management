import { act, fireEvent, render, screen } from '@testing-library/react';
import { ConsoleMermaidDiagram } from './ConsoleMermaidDiagram';

describe('ConsoleMermaidDiagram', () => {
  it('renders the diagram in the Mermaid frame', () => {
    render(
      <ConsoleMermaidDiagram
        code="graph TD; A-->B;"
        frameDocument={{ status: 'failed' }}
      />,
    );
    expect(screen.getByTitle('Mermaid diagram')).toBeInTheDocument();
  });

  it('opens the enlarged view carrying the same diagram', () => {
    render(
      <ConsoleMermaidDiagram
        code="graph TD; A-->B;"
        frameDocument={{ status: 'failed' }}
      />,
    );
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(screen.getByText('Enlarge diagram'));
    const dialog = screen.getByRole('dialog');
    expect(
      dialog.querySelector('iframe[title="Mermaid diagram"]'),
    ).not.toBeNull();
  });

  it('does not re-render the enlarged frame after the inline frame is ready', () => {
    render(
      <ConsoleMermaidDiagram
        code="graph TD; A-->B;"
        frameDocument={{ status: 'failed' }}
      />,
    );
    const inlineFrame = screen.getByTitle(
      'Mermaid diagram',
    ) as HTMLIFrameElement;
    const inlineWindow = inlineFrame.contentWindow as Window;
    const inlinePostMessage = jest
      .spyOn(inlineWindow, 'postMessage')
      .mockImplementation(() => undefined);

    fireEvent.load(inlineFrame);
    act(() => {
      window.dispatchEvent(
        new MessageEvent('message', {
          data: { type: 'size', requestId: 1, height: 260 },
          source: inlineWindow,
        }),
      );
    });
    expect(inlinePostMessage).toHaveBeenCalledWith(
      {
        type: 'render',
        requestId: 1,
        code: 'graph TD; A-->B;',
        fillWidth: false,
      },
      '*',
    );

    fireEvent.click(screen.getByText('Enlarge diagram'));
    const enlargedFrame = screen
      .getByRole('dialog')
      .querySelector('iframe[title="Mermaid diagram"]') as HTMLIFrameElement;
    const enlargedWindow = enlargedFrame.contentWindow as Window;
    const enlargedPostMessage = jest
      .spyOn(enlargedWindow, 'postMessage')
      .mockImplementation(() => undefined);

    fireEvent.load(enlargedFrame);

    expect(enlargedPostMessage).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: 'render' }),
      '*',
    );
  });

  it('closes the enlarged view again', () => {
    render(
      <ConsoleMermaidDiagram
        code="graph TD; A-->B;"
        frameDocument={{ status: 'failed' }}
      />,
    );
    fireEvent.click(screen.getByText('Enlarge diagram'));
    fireEvent.click(screen.getByLabelText('Close enlarged diagram'));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('forwards the frame source to the diagram and to the enlarged view', () => {
    render(
      <ConsoleMermaidDiagram
        code="graph TD; A-->B;"
        frameSource="data:text/html,mock"
      />,
    );
    expect(screen.getByTitle('Mermaid diagram').getAttribute('src')).toBe(
      'data:text/html,mock',
    );
    fireEvent.click(screen.getByText('Enlarge diagram'));
    const dialog = screen.getByRole('dialog');
    expect(dialog.querySelector('iframe')?.getAttribute('src')).toBe(
      'data:text/html,mock',
    );
  });
});
