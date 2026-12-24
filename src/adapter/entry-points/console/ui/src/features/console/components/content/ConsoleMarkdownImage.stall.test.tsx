import { act, fireEvent, render, screen } from '@testing-library/react';
import { CONSOLE_MARKDOWN_IMAGE_PLACEHOLDER_DELAY_MS } from '../../lib/consoleTimings';
import { ConsoleMarkdownImage } from './ConsoleMarkdownImage';

jest.mock('../../lib/clientDiagnostics', () => ({
  recordClientDiagnostic: jest.fn(),
}));

const source = 'https://example.com/diagram.png';

const passLoadingGracePeriod = (): void => {
  act(() => {
    jest.advanceTimersByTime(CONSOLE_MARKDOWN_IMAGE_PLACEHOLDER_DELAY_MS);
  });
};

describe('ConsoleMarkdownImage stall recovery', () => {
  beforeEach(() => jest.useFakeTimers());

  afterEach(() => jest.useRealTimers());

  it('shows a retry control when an image never settles', async () => {
    const { container } = render(
      <ConsoleMarkdownImage
        src={source}
        alt="diagram"
        width={null}
        height={null}
      />,
    );
    const image = container.querySelector('img') as HTMLImageElement;

    await jest.advanceTimersByTimeAsync(10 * 60 * 1000);

    expect(screen.getByTestId('console-markdown-image-frame')).toHaveAttribute(
      'data-status',
      'failed',
    );
    const retryButton = screen.getByRole('button');
    fireEvent.click(retryButton);
    passLoadingGracePeriod();
    expect(screen.getByTestId('console-markdown-image-frame')).toHaveAttribute(
      'data-status',
      'loading',
    );
    fireEvent.load(image);
    expect(
      screen.queryByTestId('console-markdown-image-frame'),
    ).not.toBeInTheDocument();
  });

  it('restarts loading after an image error and the browser comes online', async () => {
    const { container } = render(
      <ConsoleMarkdownImage
        src={source}
        alt="diagram"
        width={null}
        height={null}
      />,
    );
    await act(async () => {
      await Promise.resolve();
    });
    const image = container.querySelector('img') as HTMLImageElement;
    fireEvent.error(image);
    window.dispatchEvent(new Event('online'));
    passLoadingGracePeriod();

    expect(screen.getByTestId('console-markdown-image-frame')).toHaveAttribute(
      'data-status',
      'loading',
    );
    expect(image.getAttribute('src')).toMatch(
      new RegExp(`^${source.replace(/[.*+?^${}()|[\\]\\]/g, '\\$&')}[?&]`),
    );
    fireEvent.load(image);
    expect(
      screen.queryByTestId('console-markdown-image-frame'),
    ).not.toBeInTheDocument();
  });

  it('uses a new image request after an image error and the browser comes online', () => {
    const { container } = render(
      <ConsoleMarkdownImage
        src={source}
        alt="diagram"
        width={null}
        height={null}
      />,
    );
    const image = container.querySelector('img') as HTMLImageElement;
    const failedSrc = image.getAttribute('src');

    fireEvent.error(image);
    window.dispatchEvent(new Event('online'));

    const retriedSrc = image.getAttribute('src');
    expect(retriedSrc).not.toBe(failedSrc);
    expect(retriedSrc?.startsWith(source)).toBe(true);
  });

  it('uses a new image request after a never-settling image times out and retries', async () => {
    const { container } = render(
      <ConsoleMarkdownImage
        src={source}
        alt="diagram"
        width={null}
        height={null}
      />,
    );
    const image = container.querySelector('img') as HTMLImageElement;
    const originalSrc = image.getAttribute('src');

    await jest.advanceTimersByTimeAsync(10 * 60 * 1000);
    fireEvent.click(screen.getByRole('button'));

    const retriedSrc = image.getAttribute('src');
    expect(retriedSrc).not.toBe(originalSrc);
    expect(retriedSrc?.startsWith(source)).toBe(true);
  });
});
