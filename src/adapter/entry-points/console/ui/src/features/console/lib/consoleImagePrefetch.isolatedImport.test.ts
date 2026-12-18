import { extractProxyableImageUrlsFromMarkdown } from './consoleImagePrefetch';

describe('extractProxyableImageUrlsFromMarkdown isolated import', () => {
  it('extracts markdown and reference images in a list', () => {
    expect(
      extractProxyableImageUrlsFromMarkdown(
        '- ![inline](https://github.com/user-attachments/assets/inline)\n- ![reference][image]\n\n[image]: https://github.com/user-attachments/assets/reference',
      ),
    ).toEqual([
      'https://github.com/user-attachments/assets/inline',
      'https://github.com/user-attachments/assets/reference',
    ]);
  });
});
