import { performance } from 'node:perf_hooks';
import { extractProxyableImageUrlsFromMarkdown } from './consoleImagePrefetch';

const nestedListPattern = Array.from(
  { length: 50 },
  (_value, index) => `${' '.repeat(index)}- x`,
).join('\n');
const nestedListInput = nestedListPattern
  .repeat(Math.ceil(200_000 / nestedListPattern.length))
  .slice(0, 200_000);
const longReferenceDestinationInput = `[r]: https://github.com/user-attachments/assets/${'x'.repeat(199_000)}`;
const manyReferenceDefinitionsInput = '\n'
  .repeat(40_000)
  .replaceAll('\n', '[r]: https://github.com/user-attachments/assets/r\n');

describe('extractProxyableImageUrlsFromMarkdown performance', () => {
  it.each([
    ['long runs of [', '['.repeat(200_000)],
    ['long runs of !', '!'.repeat(200_000)],
    ['long runs of (', '('.repeat(200_000)],
    ['long runs of spaces', ' '.repeat(200_000)],
    ['![ repeated', '!['.repeat(100_000)],
    ['long runs of unmatched brackets', '['.repeat(200_000)],
    ['nested image alt openers', '![a ['.repeat(40_000)],
    ['unclosed HTML quoted attributes', '<img alt="'.repeat(25_000)],
    ['long HTML quoted attribute', `<img alt="${'x'.repeat(190_000)}`],
    ['unclosed image destinations', '![a]('.repeat(30_000)],
    ['escaped brackets', '\\['.repeat(100_000)],
    ['reference definitions', '[x]: '.repeat(40_000)],
    ['unordered list markers', '- x\n'.repeat(50_000)],
    ['ordered list markers', '1. x\n'.repeat(40_000)],
    ['underline markers', '=\n'.repeat(100_000)],
    ['nested lists', nestedListInput],
    ['HTML img prefixes', '<img '.repeat(40_000)],
    [
      'HTML img prefixes with closing angle brackets',
      `${'<img '.repeat(40_000)}>`,
    ],
    [
      'HTML img attributes with closing angle brackets',
      `${'<img x'.repeat(40_000)}>`,
    ],
    ['unclosed markdown images', '![a]('.repeat(40_000)],
    [
      'markdown image openers with closing parentheses',
      `${'!['.repeat(100_000)})`,
    ],
    ['reference definitions without destinations', '[a]: '.repeat(40_000)],
    ['long reference destination', `[a]: ${'x'.repeat(199_995)}`],
    ['long GitHub reference destination', longReferenceDestinationInput],
    ['many duplicate reference definitions', manyReferenceDefinitionsInput],
    [
      'long markdown image alt text',
      `![${'a'.repeat(199_000)}](https://github.com/user-attachments/assets/x)`,
    ],
    ['repeated markdown destination openers', ']('.repeat(100_000)],
    [
      'markdown destination with unmatched parentheses',
      `![a](${'('.repeat(190_000)}`,
    ],
    ['markdown destination with long spaces', `![a](${' '.repeat(190_000)}x`],
    ['unclosed long reference label', `[${'a'.repeat(199_000)}`],
    ['repeated unclosed HTML attributes', `${'<img a="'.repeat(25_000)}x>`],
    [
      'repeated HTML attributes without closing tag',
      '<img a="x" '.repeat(20_000),
    ],
    [
      'repeated unclosed single-quoted HTML attributes',
      "<img a='".repeat(25_000),
    ],
    [
      'repeated markdown images with angle destinations',
      '![a](<'.repeat(40_000),
    ],
    [
      'nested references and destinations',
      '['.repeat(100_000) + ']('.repeat(50_000),
    ],
    ['long runs of backticks', '`'.repeat(200_000)],
    ['repeated backtick pairs', '`a'.repeat(100_000)],
    ['repeated fenced code openers', '```\n'.repeat(50_000)],
    ['repeated image syntax with backticks', '![a](x`'.repeat(30_000)],
    ['repeated tilde fence openers', '~~~\n'.repeat(50_000)],
    [
      'repeated unclosed inline code image spans',
      '`![a](https://github.com/user-attachments/assets/x)'.repeat(4000),
    ],
  ])(
    '%s completes within the budget',
    async (_name, markdown) => {
      extractProxyableImageUrlsFromMarkdown('warm-up');
      const startedAt = performance.now();
      const extractedUrls = extractProxyableImageUrlsFromMarkdown(markdown);
      if (_name === 'many duplicate reference definitions') {
        expect(extractedUrls).toHaveLength(1);
      }
      const elapsedMilliseconds = performance.now() - startedAt;
      expect(elapsedMilliseconds).toBeLessThan(200);
    },
    10_000,
  );
});
