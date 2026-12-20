import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ConsoleMermaidDiagram } from './ConsoleMermaidDiagram';

const fetchFrameDocument = jest.fn();

describe('ConsoleMermaidDiagram', () => {
  beforeEach(() => {
    fetchFrameDocument.mockReset();
    fetchFrameDocument.mockResolvedValue({
      ok: true,
      status: 200,
      text: () => Promise.resolve('<html></html>'),
    });
    Object.defineProperty(globalThis, 'fetch', {
      configurable: true,
      writable: true,
      value: fetchFrameDocument,
    });
  });

  afterEach(() => {
    Reflect.deleteProperty(globalThis, 'fetch');
  });

  it('renders the diagram in the Mermaid frame', async () => {
    render(<ConsoleMermaidDiagram code="graph TD; A-->B;" />);
    expect(await screen.findByTitle('Mermaid diagram')).toBeInTheDocument();
  });

  it('opens the enlarged view carrying the same diagram', async () => {
    render(<ConsoleMermaidDiagram code="graph TD; A-->B;" />);
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(screen.getByText('Enlarge diagram'));
    const dialog = screen.getByRole('dialog');
    await waitFor(() =>
      expect(
        dialog.querySelector('iframe[title="Mermaid diagram"]'),
      ).not.toBeNull(),
    );
  });

  it('closes the enlarged view again', () => {
    render(<ConsoleMermaidDiagram code="graph TD; A-->B;" />);
    fireEvent.click(screen.getByText('Enlarge diagram'));
    fireEvent.click(screen.getByLabelText('Close enlarged diagram'));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('forwards the frame source to the diagram and to the enlarged view', async () => {
    render(
      <ConsoleMermaidDiagram
        code="graph TD; A-->B;"
        frameSource="data:text/html,mock"
      />,
    );
    expect(
      (await screen.findByTitle('Mermaid diagram')).getAttribute('srcdoc'),
    ).toBe('<html></html>');
    fireEvent.click(screen.getByText('Enlarge diagram'));
    const dialog = screen.getByRole('dialog');
    await waitFor(() =>
      expect(dialog.querySelector('iframe')?.getAttribute('srcdoc')).toBe(
        '<html></html>',
      ),
    );
    expect(fetchFrameDocument).toHaveBeenCalledTimes(2);
    expect(fetchFrameDocument).toHaveBeenCalledWith('data:text/html,mock');
  });
});
