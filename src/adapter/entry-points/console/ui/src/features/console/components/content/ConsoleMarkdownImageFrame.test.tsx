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

  it('renders each image loading state with its label and alt text', () => {
    cases.forEach(({ status, label, expectsAnchor }) => {
      const { unmount } = render(
        <ConsoleMarkdownImageFrame
          status={status}
          src="https://example.com/diagram.png"
          alt="diagram"
        />,
      );

      const frame = screen.getByTestId('console-markdown-image-frame');
      expect(frame).toHaveAttribute('data-status', status);
      expect(frame).toHaveTextContent(label);
      expect(frame).toHaveTextContent('diagram');
      expect(frame.closest('a')).toBe(expectsAnchor ? frame : null);
      if (expectsAnchor) {
        expect(frame).toHaveAttribute(
          'href',
          'https://example.com/diagram.png',
        );
        expect(frame).toHaveAttribute('target', '_blank');
        expect(frame).toHaveAttribute('rel', 'noopener noreferrer');
      }

      unmount();
    });
  });
});
