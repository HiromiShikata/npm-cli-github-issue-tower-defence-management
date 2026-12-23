import { extractProxyableImageUrlsFromMarkdown } from './consoleImagePrefetch';

describe('extractProxyableImageUrlsFromMarkdown', () => {
  it('extracts image URLs from adversarial Markdown and HTML inputs', () => {
    const testCases = [
      {
        name: 'nested brackets in alt text',
        input:
          '![a [b [c]] d](https://user-images.githubusercontent.com/4.png)',
        expected: ['https://user-images.githubusercontent.com/4.png'],
      },
      {
        name: 'long alt text',
        input: `![${'a'.repeat(400)}](https://user-images.githubusercontent.com/14.png)`,
        expected: ['https://user-images.githubusercontent.com/14.png'],
      },
      {
        name: 'HTML img with a greater-than sign in a quoted attribute',
        input:
          '<img alt="a>b" src="https://user-images.githubusercontent.com/17.png">',
        expected: ['https://user-images.githubusercontent.com/17.png'],
      },
      {
        name: 'long markdown destination',
        input: `![a](https://user-images.githubusercontent.com/${'b'.repeat(600)}.png)`,
        expected: [
          `https://user-images.githubusercontent.com/${'b'.repeat(600)}.png`,
        ],
      },
      {
        name: 'balanced parentheses in a long markdown destination',
        input: `![a](https://user-images.githubusercontent.com/x(${'c'.repeat(300)})y.png)`,
        expected: [
          `https://user-images.githubusercontent.com/x(${'c'.repeat(300)})y.png`,
        ],
      },
      {
        name: 'reference definition with a long label',
        input: `[${'l'.repeat(300)}]: https://user-images.githubusercontent.com/21.png`,
        expected: ['https://user-images.githubusercontent.com/21.png'],
      },
      {
        name: 'HTML img with a long prefix before src',
        input: `<img alt="${'a'.repeat(1500)}" src="https://user-images.githubusercontent.com/22.png">`,
        expected: ['https://user-images.githubusercontent.com/22.png'],
      },
      {
        name: 'HTML img with a long src',
        input: `<img src="https://user-images.githubusercontent.com/${'d'.repeat(600)}.png">`,
        expected: [
          `https://user-images.githubusercontent.com/${'d'.repeat(600)}.png`,
        ],
      },
    ];

    expect(
      testCases.map((testCase) => ({
        name: testCase.name,
        urls: extractProxyableImageUrlsFromMarkdown(testCase.input),
      })),
    ).toEqual(
      testCases.map((testCase) => ({
        name: testCase.name,
        urls: testCase.expected,
      })),
    );
  });

  it.each([
    [
      'markdown image',
      '![alt](https://github.com/user-attachments/assets/one)',
      ['https://github.com/user-attachments/assets/one'],
    ],
    [
      'markdown image with balanced brackets in alt text',
      '![a [b] c](https://github.com/user-attachments/assets/bracket)',
      ['https://github.com/user-attachments/assets/bracket'],
    ],
    [
      'markdown image with escaped bracket in alt text',
      '![a \\] b](https://github.com/user-attachments/assets/escaped)',
      ['https://github.com/user-attachments/assets/escaped'],
    ],
    [
      'markdown image with alt text spanning a line break',
      '![a\nb](https://github.com/user-attachments/assets/multiline-alt)',
      ['https://github.com/user-attachments/assets/multiline-alt'],
    ],
    [
      'markdown image with title and angle brackets',
      '![alt](<https://github.com/user-attachments/assets/angle one> "title")',
      ['https://github.com/user-attachments/assets/angle%20one'],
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
      'reference URL decodes entities after cleanUrl',
      '[r]: https://github.com/user-attachments/assets/a?x=1&amp;y=2',
      ['https://github.com/user-attachments/assets/a?x=1&y=2'],
    ],
    [
      'reference URL decodes a named entity in a query',
      '[r]: https://github.com/user-attachments/assets/a?x=1&copy;2',
      ['https://github.com/user-attachments/assets/a?x=1©2'],
    ],
    [
      'reference URL decodes a numeric entity in a path',
      '[r]: https://github.com/user-attachments/assets/&#x41;b',
      ['https://github.com/user-attachments/assets/Ab'],
    ],
    [
      'reference URL decodes a non-breaking-space entity in a path',
      '[r]: https://github.com/user-attachments/assets/a&nbsp;b',
      ['https://github.com/user-attachments/assets/a b'],
    ],
    [
      'inline HTML image with double-quoted src',
      '<img src="https://private-user-images.githubusercontent.com/1/two.png">',
      ['https://private-user-images.githubusercontent.com/1/two.png'],
    ],
    [
      'inline HTML image with uppercase tag and attribute',
      '<IMG SRC="https://private-user-images.githubusercontent.com/1/upper.png">',
      ['https://private-user-images.githubusercontent.com/1/upper.png'],
    ],
    [
      'inline HTML image with mixed-case attribute name',
      "<img Src='https://private-user-images.githubusercontent.com/1/mixed.png'>",
      ['https://private-user-images.githubusercontent.com/1/mixed.png'],
    ],
    [
      'inline HTML image with single-quoted and unquoted src',
      "<img src='https://private-user-images.githubusercontent.com/1/one.png'><img src=https://private-user-images.githubusercontent.com/1/two.png>",
      [
        'https://private-user-images.githubusercontent.com/1/one.png',
        'https://private-user-images.githubusercontent.com/1/two.png',
      ],
    ],
    [
      'HTML image decodes entities without URI encoding',
      '<img src="https://private-user-images.githubusercontent.com/1/a&amp;b.png">',
      ['https://private-user-images.githubusercontent.com/1/a&b.png'],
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
      'disallowed host with a githubusercontent suffix',
      '![x](https://evil.example/.githubusercontent.com/a.png)',
      [],
    ],
    [
      'disallowed user-images host suffix',
      '<img src="https://evil.example/.githubusercontent.com/b.png">',
      [],
    ],
    [
      'disallowed user-images subdomain suffix',
      '![x](https://user-images.githubusercontent.com.evil.example/c.png)',
      [],
    ],
    [
      'allowed private user images host',
      '![x](https://private-user-images.githubusercontent.com/1/ok.png)',
      ['https://private-user-images.githubusercontent.com/1/ok.png'],
    ],
    [
      'image inside a tilde fence',
      '~~~\n![t](https://github.com/user-attachments/assets/tilde)\n~~~',
      [],
    ],
    [
      'HTML img inside an inline code span',
      '`<img src="https://github.com/user-attachments/assets/codehtml">`',
      [],
    ],
    [
      'HTML img whose quoted alt text holds a code span',
      '<img alt="青（主色とリンク `#2F5E9E`）" src="https://github.com/user-attachments/assets/altcode">',
      ['https://github.com/user-attachments/assets/altcode'],
    ],
    [
      'HTML img whose quoted alt text holds two code spans',
      '<img alt="案 1（文字 `#1B2A41`、リンク `#2F5E9E`）" src="https://github.com/user-attachments/assets/altcodetwo">',
      ['https://github.com/user-attachments/assets/altcodetwo'],
    ],
    [
      'HTML img with a code span in alt text inside an indented list item',
      '    - 案 4\n\n      <img alt="案 4（主色 `#1E3A8A`）" src="https://github.com/user-attachments/assets/altcodelist">',
      ['https://github.com/user-attachments/assets/altcodelist'],
    ],
    [
      'HTML img with a code span in alt text followed by a code span holding an HTML img',
      '<img alt="`a`" src="https://github.com/user-attachments/assets/altcodefirst"> `<img src="https://github.com/user-attachments/assets/hiddencode">`',
      ['https://github.com/user-attachments/assets/altcodefirst'],
    ],
    [
      'code span opened before an HTML img with a backtick in alt text stays code',
      '`x <img alt="a`" src="https://github.com/user-attachments/assets/spanbefore">',
      [],
    ],
    [
      'unclosed backtick is literal',
      '` ![u](https://github.com/user-attachments/assets/unclosed)',
      ['https://github.com/user-attachments/assets/unclosed'],
    ],
    [
      'image after a closed code span is included',
      '`x` ![v](https://github.com/user-attachments/assets/after)',
      ['https://github.com/user-attachments/assets/after'],
    ],
    [
      'double-backtick span containing a single backtick',
      '``a`![w](https://github.com/user-attachments/assets/dbl)``',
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
    [
      'unclosed markdown image at the end of a line',
      '![PXL.jpg](https://github.com/user-attachments/assets/0208…\n',
      [],
    ],
    [
      'unclosed markdown image followed by a closed link',
      '![a](https://github.com/user-attachments/assets/open\n\n[x](https://example.com/x)',
      [],
    ],
    [
      'unclosed markdown image at the end of input',
      '![a](https://github.com/user-attachments/assets/noclose',
      [],
    ],
    [
      'markdown destination followed by unquoted text before the closing parenthesis',
      '![a](https://github.com/user-attachments/assets/spaced path)',
      [],
    ],
    [
      'markdown image with a title and the closing parenthesis on the next line',
      '![a](https://github.com/user-attachments/assets/titled "t"\n)',
      ['https://github.com/user-attachments/assets/titled'],
    ],
    [
      'markdown image whose closing parenthesis is on the next line',
      '![a](https://github.com/user-attachments/assets/nextline\n)',
      ['https://github.com/user-attachments/assets/nextline'],
    ],
    [
      'markdown image with a double-quoted title containing a parenthesis',
      '![a](https://github.com/user-attachments/assets/dq "a)b")',
      ['https://github.com/user-attachments/assets/dq'],
    ],
    [
      'markdown image with a single-quoted title containing a parenthesis',
      "![a](https://github.com/user-attachments/assets/sq 'a)b')",
      ['https://github.com/user-attachments/assets/sq'],
    ],
    [
      'blank line before the closing parenthesis of a markdown image',
      '![a](https://github.com/user-attachments/assets/blank\n\n)',
      [],
    ],
    [
      'markdown image with an escaped quote inside its title',
      '![a](https://github.com/user-attachments/assets/esc "a\\"b")',
      ['https://github.com/user-attachments/assets/esc'],
    ],
    [
      'blank line inside a markdown image title',
      '![a](https://github.com/user-attachments/assets/gap "a\n\nb")',
      [],
    ],
    [
      'markdown image whose closing parenthesis follows a CRLF line ending',
      '![a](https://github.com/user-attachments/assets/crlf\r\n)',
      ['https://github.com/user-attachments/assets/crlf'],
    ],
    [
      'unbalanced opening parenthesis in a double-quoted title',
      '![a](https://github.com/user-attachments/assets/op "x(y")',
      ['https://github.com/user-attachments/assets/op'],
    ],
    [
      'unbalanced opening parenthesis in a single-quoted title',
      "![a](https://github.com/user-attachments/assets/op2 'x(y')",
      ['https://github.com/user-attachments/assets/op2'],
    ],
    [
      'backslash before a line break inside a title',
      '![a](https://github.com/user-attachments/assets/bs "a\\\nb")',
      ['https://github.com/user-attachments/assets/bs'],
    ],
    [
      'balanced parentheses inside a double-quoted title',
      '![a](https://github.com/user-attachments/assets/yz "x(y)(z")',
      ['https://github.com/user-attachments/assets/yz'],
    ],
    [
      'unbalanced opening parenthesis in a title that spans two lines',
      '![a](https://github.com/user-attachments/assets/twoline "x(y\nz")',
      ['https://github.com/user-attachments/assets/twoline'],
    ],
    [
      'backslash before a CRLF line break inside a title',
      '![a](https://github.com/user-attachments/assets/bscrlf "a\\\r\nb")',
      ['https://github.com/user-attachments/assets/bscrlf'],
    ],
    ['empty text', '  ', []],
  ])('%s', (_name, markdown, expected) => {
    expect(extractProxyableImageUrlsFromMarkdown(markdown)).toEqual(expected);
  });
});
