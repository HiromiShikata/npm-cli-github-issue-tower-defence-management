import { render, screen } from '@testing-library/react';
import { ConsoleMarkdownImageFrame } from './ConsoleMarkdownImageFrame';

describe('ConsoleMarkdownImageFrame', () => {
  const cases = [
    {
      status: 'loading' as const,
      label: '読み込み中',
      expectsAnchor: false,
    },
    {
      status: 'failed' as const,
      label: '読み込み失敗 ・ 開く ↗',
      expectsAnchor: true,
    },
  ];

  it('renders each image loading state with its label and alt text', async () => {
    for (const { status, label, expectsAnchor } of cases) {
      const { unmount } = render(
        <ConsoleMarkdownImageFrame
          status={status}
          src="https://example.com/diagram.png"
          alt="diagram"
        />,
      );

      const frame = screen.getByTestId('console-markdown-image-frame');
      await expect(frame).toHaveAttribute('data-status', status);
      expect(frame).toHaveTextContent(label);
      expect(frame).toHaveTextContent('diagram');
      expect(frame.closest('a')).toBe(expectsAnchor ? frame : null);
      if (expectsAnchor) {
        await expect(frame).toHaveAttribute(
          'href',
          'https://example.com/diagram.png',
        );
        await expect(frame).toHaveAttribute('target', '_blank');
        await expect(frame).toHaveAttribute('rel', 'noopener noreferrer');
      }

      unmount();
    }
  });
});
