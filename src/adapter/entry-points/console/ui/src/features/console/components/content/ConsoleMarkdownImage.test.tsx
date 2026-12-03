import { fireEvent, render, screen } from '@testing-library/react';
import { ConsoleMarkdownImage } from './ConsoleMarkdownImage';

describe('ConsoleMarkdownImage', () => {
  it('shows a loading frame and hides the image until it loads', () => {
    const { container } = render(
      <ConsoleMarkdownImage
        src="https://example.com/diagram.png"
        alt="diagram"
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

  it('shows a failed frame after the image errors', () => {
    const { container } = render(
      <ConsoleMarkdownImage
        src="https://example.com/diagram.png"
        alt="diagram"
      />,
    );
    const image = container.querySelector('img');
    expect(image).not.toBeNull();

    fireEvent.error(image as HTMLImageElement);

    expect(screen.getByTestId('console-markdown-image-frame')).toHaveAttribute(
      'data-status',
      'failed',
    );
    expect(screen.getByText('読み込み失敗 ・ 開く ↗')).toBeInTheDocument();
    expect(image).toHaveAttribute('hidden', '');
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
