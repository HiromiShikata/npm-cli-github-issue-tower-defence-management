import { act, fireEvent, render, screen } from '@testing-library/react';
import { ConsoleMarkdownImage } from './ConsoleMarkdownImage';

jest.mock('../../lib/clientDiagnostics', () => ({
  recordClientDiagnostic: jest.fn(),
}));

let storedCopy: unknown;
Object.defineProperty(globalThis, 'caches', {
  configurable: true,
  value: {
    open: async () => ({ match: async () => storedCopy }),
  },
});

describe('ConsoleMarkdownImage', () => {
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
          src="/api/img?url=https%3A%2F%2Fgithub.com%2Fuser-attachments%2Fassets%2Fdiagram.png&itemUrl=https%3A%2F%2Fgithub.com%2Fowner%2Frepo%2Fissues%2F1"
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

  describe('loading frame grace period', () => {
    const flushStoredCopyCheck = async () => {
      await act(async () => {
        for (let step = 0; step < 10; step += 1) {
          await Promise.resolve();
        }
      });
    };

    beforeEach(() => {
      jest.useFakeTimers();
      storedCopy = {};
    });

    afterEach(() => {
      storedCopy = undefined;
      jest.useRealTimers();
    });

    it('shows the loading frame at once for an image without a stored copy', async () => {
      storedCopy = undefined;
      render(
        <ConsoleMarkdownImage
          src="/api/img?url=https%3A%2F%2Fgithub.com%2Fuser-attachments%2Fassets%2Fdiagram.png&itemUrl=https%3A%2F%2Fgithub.com%2Fowner%2Frepo%2Fissues%2F1"
          alt="diagram"
          width={null}
          height={null}
        />,
      );
      await flushStoredCopyCheck();

      expect(
        screen.getByTestId('console-markdown-image-frame'),
      ).toHaveAttribute('data-status', 'loading');
    });

    it('does not show the loading frame for a stored image that loads within the grace period', async () => {
      const { container } = render(
        <ConsoleMarkdownImage
          src="/api/img?url=https%3A%2F%2Fgithub.com%2Fuser-attachments%2Fassets%2Fdiagram.png&itemUrl=https%3A%2F%2Fgithub.com%2Fowner%2Frepo%2Fissues%2F1"
          alt="diagram"
          width={null}
          height={null}
        />,
      );
      const image = container.querySelector('img') as HTMLImageElement;
      await flushStoredCopyCheck();

      act(() => {
        jest.advanceTimersByTime(100);
      });
      expect(
        screen.queryByTestId('console-markdown-image-frame'),
      ).not.toBeInTheDocument();

      fireEvent.load(image);
      act(() => {
        jest.advanceTimersByTime(1000);
      });

      expect(
        screen.queryByTestId('console-markdown-image-frame'),
      ).not.toBeInTheDocument();
      expect(image).not.toHaveAttribute('hidden');
    });

    it('shows the loading frame only after the grace period while a stored image is still loading', async () => {
      const { container } = render(
        <ConsoleMarkdownImage
          src="/api/img?url=https%3A%2F%2Fgithub.com%2Fuser-attachments%2Fassets%2Fdiagram.png&itemUrl=https%3A%2F%2Fgithub.com%2Fowner%2Frepo%2Fissues%2F1"
          alt="diagram"
          width={null}
          height={null}
        />,
      );
      await flushStoredCopyCheck();

      act(() => {
        jest.advanceTimersByTime(199);
      });
      expect(
        screen.queryByTestId('console-markdown-image-frame'),
      ).not.toBeInTheDocument();

      act(() => {
        jest.advanceTimersByTime(1);
      });
      expect(
        screen.getByTestId('console-markdown-image-frame'),
      ).toHaveAttribute('data-status', 'loading');
      expect(container.querySelector('img')).toHaveAttribute('hidden', '');
    });
  });

  it('replaces the loading frame with a visible image after load', () => {
    const { container } = render(
      <ConsoleMarkdownImage
        src="/api/img?url=https%3A%2F%2Fgithub.com%2Fuser-attachments%2Fassets%2Fdiagram.png&itemUrl=https%3A%2F%2Fgithub.com%2Fowner%2Frepo%2Fissues%2F1"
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

  it('shows a failed frame after the image errors', () => {
    const { container } = render(
      <ConsoleMarkdownImage
        src="/api/img?url=https%3A%2F%2Fgithub.com%2Fuser-attachments%2Fassets%2Fdiagram.png&itemUrl=https%3A%2F%2Fgithub.com%2Fowner%2Frepo%2Fissues%2F1"
        alt="diagram"
        width={null}
        height={null}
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
          src="/api/img?url=https%3A%2F%2Fgithub.com%2Fuser-attachments%2Fassets%2Fdiagram.png&itemUrl=https%3A%2F%2Fgithub.com%2Fowner%2Frepo%2Fissues%2F1"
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
