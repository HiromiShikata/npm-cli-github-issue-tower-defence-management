import { act, fireEvent, render, screen } from '@testing-library/react';
import { sharedConsoleRequestPriorityGate } from '../../lib/consoleRequestPriorityGate';
import { CONSOLE_MARKDOWN_IMAGE_PLACEHOLDER_DELAY_MS } from '../../lib/consoleTimings';
import { ConsoleMarkdownImage } from './ConsoleMarkdownImage';

describe('ConsoleMarkdownImage', () => {
  it.each([{ event: 'load' as const }, { event: 'error' as const }])(
    'releases the foreground media hold after $event',
    ({ event }) => {
      const { container } = render(
        <ConsoleMarkdownImage
          src="https://example.com/diagram.png"
          alt="diagram"
          width={null}
          height={null}
        />,
      );
      const image = container.querySelector('img') as HTMLImageElement;

      expect(sharedConsoleRequestPriorityGate.tryStartBackground()).toBeNull();
      if (event === 'load') fireEvent.load(image);
      else fireEvent.error(image);

      const release = sharedConsoleRequestPriorityGate.tryStartBackground();
      expect(release).not.toBeNull();
      release?.();
    },
  );

  it('wraps a loaded image in a new-tab link', () => {
    const { container } = render(
      <ConsoleMarkdownImage
        src="https://github.com/user-attachments/assets/diagram.png"
        alt="diagram"
        width={null}
        height={null}
      />,
    );
    const image = container.querySelector('img') as HTMLImageElement;
    fireEvent.load(image);

    const link = screen.getByRole('link');
    expect(link).toHaveAttribute('href', image.src);
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    expect(link).toContainElement(image);
  });

  it('does not add a second link when an ancestor link already exists', () => {
    const { container } = render(
      <a href="https://example.com/original">
        <ConsoleMarkdownImage
          src="https://example.com/diagram.png"
          alt="diagram"
          width={null}
          height={null}
        />
      </a>,
    );
    const image = container.querySelector('img') as HTMLImageElement;
    fireEvent.load(image);

    expect(container.querySelectorAll('a[href]')).toHaveLength(1);
    expect(container.querySelectorAll('a[target="_blank"]')).toHaveLength(0);
    expect(container.querySelector('a[href]')).toHaveAttribute(
      'href',
      'https://example.com/original',
    );
    expect(container.querySelector('a[href]')).toContainElement(image);
  });

  it('shows a loading frame and hides the image until it loads', () => {
    const { container } = render(
      <ConsoleMarkdownImage
        src="https://example.com/diagram.png"
        alt="diagram"
        width={null}
        height={null}
      />,
    );

    expect(screen.getByTestId('console-markdown-image-frame')).toHaveAttribute(
      'data-status',
      'loading',
    );
    expect(container.querySelector('img')).toHaveAttribute('hidden', '');
  });

  it('replaces the loading frame with a visible image after load', () => {
    const { container } = render(
      <ConsoleMarkdownImage
        src="https://example.com/diagram.png"
        alt="diagram"
        width={null}
        height={null}
      />,
    );
    const image = container.querySelector('img');
    expect(image).not.toBeNull();

    fireEvent.load(image as HTMLImageElement);

    expect(
      screen.queryByTestId('console-markdown-image-frame'),
    ).not.toBeInTheDocument();
    expect(image).not.toHaveAttribute('hidden');
  });

  it('keeps the loading frame after the first image error', () => {
    jest.useFakeTimers();
    const { container } = render(
      <ConsoleMarkdownImage
        src="https://example.com/diagram.png"
        alt="diagram"
        width={null}
        height={null}
      />,
    );
    const image = container.querySelector('img');
    expect(image).not.toBeNull();

    fireEvent.error(image as HTMLImageElement);
    act(() => {
      jest.advanceTimersByTime(CONSOLE_MARKDOWN_IMAGE_PLACEHOLDER_DELAY_MS);
    });

    expect(screen.getByTestId('console-markdown-image-frame')).toHaveAttribute(
      'data-status',
      'loading',
    );
    expect(
      screen.queryByText('読み込み失敗 ・ 開く ↗'),
    ).not.toBeInTheDocument();
    expect(image).toHaveAttribute('hidden', '');
    jest.useRealTimers();
  });

  it('retries a directly loaded image after the first failure', () => {
    jest.useFakeTimers();
    const { container } = render(
      <ConsoleMarkdownImage
        src="https://example.com/direct.png"
        alt="direct"
        width={null}
        height={null}
      />,
    );
    const image = container.querySelector('img') as HTMLImageElement;

    fireEvent.error(image);
    act(() => {
      jest.advanceTimersByTime(1000);
    });
    expect(image.src).toContain('attempt=1');
    jest.useRealTimers();
  });

  it('does not show a frame for an image already complete at mount', () => {
    const completeDescriptor = Object.getOwnPropertyDescriptor(
      HTMLImageElement.prototype,
      'complete',
    );
    const naturalWidthDescriptor = Object.getOwnPropertyDescriptor(
      HTMLImageElement.prototype,
      'naturalWidth',
    );
    Object.defineProperty(HTMLImageElement.prototype, 'complete', {
      configurable: true,
      value: true,
    });
    Object.defineProperty(HTMLImageElement.prototype, 'naturalWidth', {
      configurable: true,
      value: 640,
    });

    try {
      const { container } = render(
        <ConsoleMarkdownImage
          src="https://example.com/diagram.png"
          alt="diagram"
          width={null}
          height={null}
        />,
      );

      expect(
        screen.queryByTestId('console-markdown-image-frame'),
      ).not.toBeInTheDocument();
      expect(container.querySelector('img')).not.toHaveAttribute('hidden');
    } finally {
      if (completeDescriptor === undefined) {
        delete (HTMLImageElement.prototype as { complete?: boolean }).complete;
      } else {
        Object.defineProperty(
          HTMLImageElement.prototype,
          'complete',
          completeDescriptor,
        );
      }
      if (naturalWidthDescriptor === undefined) {
        delete (HTMLImageElement.prototype as { naturalWidth?: number })
          .naturalWidth;
      } else {
        Object.defineProperty(
          HTMLImageElement.prototype,
          'naturalWidth',
          naturalWidthDescriptor,
        );
      }
    }
  });
});
