import { fireEvent, render, waitFor } from '@testing-library/react';
import { ConsoleMarkdownImage } from './ConsoleMarkdownImage';

jest.mock('../../lib/consoleImagePrefetch', () => ({
  hasStoredImageCopy: jest.fn().mockResolvedValue(false),
  hasStoredImageCopySynchronously: jest.fn().mockReturnValue(false),
  consoleImageFailureOf: jest.fn().mockReturnValue({
    cause: 'not_found',
    httpStatus: 404,
  }),
}));

describe('ConsoleMarkdownImage manual retry identity', () => {
  it('uses a fresh request identifier for every consecutive retry', async () => {
    const { container, getByRole } = render(
      <ConsoleMarkdownImage
        src="https://example.test/image.png"
        alt="image"
        width={null}
        height={null}
      />,
    );
    const image = container.querySelector('img') as HTMLImageElement;
    for (let failure = 0; failure < 5; failure += 1) {
      fireEvent.error(image);
    }
    fireEvent.click(getByRole('button', { name: '画像の読み込みを再試行' }));
    await waitFor(() =>
      expect(
        (container.querySelector('img') as HTMLImageElement).src,
      ).toContain('attempt=1'),
    );
    const firstRetrySrc = (container.querySelector('img') as HTMLImageElement)
      .src;
    fireEvent.error(container.querySelector('img') as HTMLImageElement);
    fireEvent.click(getByRole('button', { name: '画像の読み込みを再試行' }));
    const secondRetrySrc = (container.querySelector('img') as HTMLImageElement)
      .src;
    expect(firstRetrySrc).toContain('attempt=1');
    expect(secondRetrySrc).toContain('attempt=2');
    expect(secondRetrySrc).not.toBe(firstRetrySrc);
  });
});
