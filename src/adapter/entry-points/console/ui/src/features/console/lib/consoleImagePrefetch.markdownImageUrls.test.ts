import { extractProxyableImageUrlsFromMarkdown } from './consoleImagePrefetch';

describe('extractProxyableImageUrlsFromMarkdown', () => {
  it.each([
    [
      'markdown image',
      '![alt](https://github.com/user-attachments/assets/one)',
      ['https://github.com/user-attachments/assets/one'],
    ],
    [
      'reference-style image',
      '[x]: https://github.com/user-attachments/assets/ref\n\n![alt][x]',
      ['https://github.com/user-attachments/assets/ref'],
    ],
    [
      'reference-style image with encoding-safe URL',
      '![r][r]\n\n[r]: https://github.com/user-attachments/assets/reference-safe-123',
      ['https://github.com/user-attachments/assets/reference-safe-123'],
    ],
    [
      'reference URL ending with a fenced-code marker',
      '![r][r]\n\n[r]: https://github.com/user-attachments/assets/q```',
      ['https://github.com/user-attachments/assets/q%60%60%60'],
    ],
    [
      'reference URL followed by an HTML tag',
      '![r][r]\n\n[r]: https://github.com/user-attachments/assets/q<br>',
      ['https://github.com/user-attachments/assets/q%3Cbr%3E'],
    ],
    [
      'reference URL containing image syntax',
      '![r][r]\n\n[r]: https://github.com/user-attachments/assets/q![b](http://example.com/a.png)_![b](http://example.com/a.png)',
      [
        'https://github.com/user-attachments/assets/q!%5Bb%5D(http://example.com/a.png)_!%5Bb%5D(http://example.com/a.png)',
      ],
    ],
    [
      'reference URL containing link syntax',
      '![r][r]\n\n[r]: https://github.com/user-attachments/assets/q[l](https://github.com/user-attachments/assets/w) ',
      [
        'https://github.com/user-attachments/assets/q%5Bl%5D(https://github.com/user-attachments/assets/w)',
      ],
    ],
    [
      'reference image syntax inside inline code',
      '`![r][r]\n\n[r]: https://github.com/user-attachments/assets/q![q](https://github.com/user-attachments/files/9/a.png)',
      [
        'https://github.com/user-attachments/assets/q!%5Bq%5D(https://github.com/user-attachments/files/9/a.png)',
      ],
    ],
    [
      'reference URL ending with an inline-code marker',
      '![r][r]\n\n[r]: https://github.com/user-attachments/assets/q`',
      ['https://github.com/user-attachments/assets/q%60'],
    ],
    [
      'inline HTML image',
      '<img src="https://private-user-images.githubusercontent.com/1/two.png">',
      ['https://private-user-images.githubusercontent.com/1/two.png'],
    ],
    [
      'images in a list',
      '- ![one](https://github.com/user-attachments/assets/list-one)\n- ![two](https://github.com/user-attachments/assets/list-two)',
      [
        'https://github.com/user-attachments/assets/list-one',
        'https://github.com/user-attachments/assets/list-two',
      ],
    ],
    [
      'images in a table',
      '| A | B |\n|---|---|\n| ![one](https://github.com/user-attachments/assets/table-one) | ![two](https://github.com/user-attachments/assets/table-two) |',
      [
        'https://github.com/user-attachments/assets/table-one',
        'https://github.com/user-attachments/assets/table-two',
      ],
    ],
    [
      'image in a blockquote',
      '> ![one](https://github.com/user-attachments/assets/quote)',
      ['https://github.com/user-attachments/assets/quote'],
    ],
    [
      'image in a fenced code block',
      '```\n![code](https://github.com/user-attachments/assets/code)\n```',
      [],
    ],
    [
      'image in an inline code span',
      '`![inline](https://github.com/user-attachments/assets/inline)`',
      [],
    ],
    [
      'legacy GitHub assets image',
      '![legacy](https://github.com/octo-org/octo-repo/assets/123456/0a07a387-df2a-4fb7-8adb-c1b98bce6526)',
      [
        'https://github.com/octo-org/octo-repo/assets/123456/0a07a387-df2a-4fb7-8adb-c1b98bce6526',
      ],
    ],
    [
      'duplicates and non-proxyable images',
      '![one](https://github.com/user-attachments/assets/one) ![same](https://github.com/user-attachments/assets/one) ![x](https://example.com/x.png) ![d](data:image/png;base64,x)',
      ['https://github.com/user-attachments/assets/one'],
    ],
    ['empty text', '  ', []],
  ])('%s', (_name, markdown, expected) => {
    expect(extractProxyableImageUrlsFromMarkdown(markdown)).toEqual(expected);
  });
});
