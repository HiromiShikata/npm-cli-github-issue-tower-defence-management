import { extractProxyableImageUrlsFromMarkdown } from './consoleImagePrefetch';

const SMALL_LENGTH = 50_000;
const LARGE_LENGTH = 400_000;
const MAX_GROWTH_FACTOR = 24;
const MIN_BASELINE_MILLISECONDS = 1;
const TIMING_RUNS = 7;
const DUPLICATE_DEFINITION_COUNT = 40_000;

const repeatToLength = (unit: string, length: number): string =>
  unit.repeat(Math.ceil(length / unit.length)).slice(0, length);

const nestedListUnit = Array.from(
  { length: 50 },
  (_value, index) => `${' '.repeat(index)}- x`,
).join('\n');

const cases: ReadonlyArray<readonly [string, (length: number) => string]> = [
  ['long runs of [', (length) => '['.repeat(length)],
  ['long runs of !', (length) => '!'.repeat(length)],
  ['long runs of (', (length) => '('.repeat(length)],
  ['long runs of spaces', (length) => ' '.repeat(length)],
  ['![ repeated', (length) => '!['.repeat(length / 2)],
  ['long runs of unmatched brackets', (length) => '['.repeat(length)],
  ['nested image alt openers', (length) => '![a ['.repeat(length / 4)],
  [
    'unclosed HTML quoted attributes',
    (length) => '<img alt="'.repeat(length / 8),
  ],
  [
    'long HTML quoted attribute',
    (length) => `<img alt="${'x'.repeat(length - 10)}`,
  ],
  ['unclosed image destinations', (length) => '![a]('.repeat(length / 5)],
  ['escaped brackets', (length) => '\\['.repeat(length / 2)],
  ['reference definitions', (length) => '[x]: '.repeat(length / 5)],
  ['unordered list markers', (length) => '- x\n'.repeat(length / 4)],
  ['ordered list markers', (length) => '1. x\n'.repeat(length / 5)],
  ['underline markers', (length) => '=\n'.repeat(length / 2)],
  ['nested lists', (length) => repeatToLength(`${nestedListUnit}\n`, length)],
  ['HTML img prefixes', (length) => '<img '.repeat(length / 5)],
  [
    'HTML img prefixes with closing angle brackets',
    (length) => `${'<img '.repeat(length / 5)}>`,
  ],
  [
    'HTML img attributes with closing angle brackets',
    (length) => `${'<img x'.repeat(length / 6)}>`,
  ],
  ['unclosed markdown images', (length) => '![a]('.repeat(length / 5)],
  [
    'markdown image openers with closing parentheses',
    (length) => `${'!['.repeat(length / 2)})`,
  ],
  [
    'reference definitions without destinations',
    (length) => '[a]: '.repeat(length / 5),
  ],
  ['long reference destination', (length) => `[a]: ${'x'.repeat(length - 5)}`],
  [
    'long GitHub reference destination',
    (length) =>
      `[r]: https://github.com/user-attachments/assets/${'x'.repeat(length - 60)}`,
  ],
  [
    'many duplicate reference definitions',
    (length) =>
      '[r]: https://github.com/user-attachments/assets/r\n'.repeat(length / 49),
  ],
  [
    'long markdown image alt text',
    (length) =>
      `![${'a'.repeat(length - 60)}](https://github.com/user-attachments/assets/x)`,
  ],
  [
    'repeated markdown destination openers',
    (length) => ']('.repeat(length / 2),
  ],
  [
    'markdown destination with unmatched parentheses',
    (length) => `![a](${'('.repeat(length - 6)}`,
  ],
  [
    'markdown destination with long spaces',
    (length) => `![a](${' '.repeat(length - 6)}x`,
  ],
  ['unclosed long reference label', (length) => `[${'a'.repeat(length - 1)}`],
  [
    'repeated unclosed HTML attributes',
    (length) => `${'<img a="'.repeat(length / 8)}x>`,
  ],
  [
    'repeated HTML attributes without closing tag',
    (length) => '<img a="x" '.repeat(length / 10),
  ],
  [
    'repeated unclosed single-quoted HTML attributes',
    (length) => "<img a='".repeat(length / 8),
  ],
  [
    'repeated markdown images with angle destinations',
    (length) => '![a](<'.repeat(length / 6),
  ],
  [
    'nested references and destinations',
    (length) => `${'['.repeat((length * 2) / 3)}${']('.repeat(length / 3)}`,
  ],
  ['long runs of backticks', (length) => '`'.repeat(length)],
  ['repeated backtick pairs', (length) => '`a'.repeat(length / 2)],
  ['repeated fenced code openers', (length) => '```\n'.repeat(length / 4)],
  [
    'repeated image syntax with backticks',
    (length) => '![a](x`'.repeat(length / 7),
  ],
  ['repeated tilde fence openers', (length) => '~~~\n'.repeat(length / 4)],
  [
    'repeated unclosed inline code image spans',
    (length) =>
      '`![a](https://github.com/user-attachments/assets/x)'.repeat(length / 53),
  ],
];

const extractionMillisecondsPerCall = (
  generate: (length: number) => string,
  inputLengthCharacters: number,
  inputCallCount: number,
  firstUniqueInputIndex: number,
): number => {
  const markdownInputs = Array.from(
    { length: inputCallCount },
    (_value, callIndex) => {
      return `${generate(inputLengthCharacters)}${' '.repeat(
        firstUniqueInputIndex + callIndex,
      )}`;
    },
  );
  const startedAt = process.threadCpuUsage();
  for (const markdown of markdownInputs) {
    extractProxyableImageUrlsFromMarkdown(markdown);
  }
  const elapsed = process.threadCpuUsage(startedAt);
  return (elapsed.user + elapsed.system) / 1000 / inputCallCount;
};

describe('extractProxyableImageUrlsFromMarkdown performance', () => {
  it('extracts the duplicate-reference input to a single URL', () => {
    const markdown = '\n'
      .repeat(DUPLICATE_DEFINITION_COUNT)
      .replaceAll('\n', '[r]: https://github.com/user-attachments/assets/r\n');
    expect(extractProxyableImageUrlsFromMarkdown(markdown)).toHaveLength(1);
  });

  it.each(cases)(
    '%s grows linearly, not quadratically, with the input length',
    (_name, generate) => {
      let uniqueInputIndex = 0;
      extractionMillisecondsPerCall(
        generate,
        SMALL_LENGTH,
        1,
        uniqueInputIndex,
      );
      uniqueInputIndex += 1;
      const samples = Array.from({ length: TIMING_RUNS }, () => {
        const smallMilliseconds = extractionMillisecondsPerCall(
          generate,
          SMALL_LENGTH,
          LARGE_LENGTH / SMALL_LENGTH,
          uniqueInputIndex,
        );
        uniqueInputIndex += LARGE_LENGTH / SMALL_LENGTH;
        const largeMilliseconds = extractionMillisecondsPerCall(
          generate,
          LARGE_LENGTH,
          1,
          uniqueInputIndex,
        );
        uniqueInputIndex += 1;
        return { smallMilliseconds, largeMilliseconds };
      });
      const smallMilliseconds = Math.min(
        ...samples.map((sample) => sample.smallMilliseconds),
      );
      const largeMilliseconds = Math.min(
        ...samples.map((sample) => sample.largeMilliseconds),
      );
      const growth =
        largeMilliseconds /
        Math.max(smallMilliseconds, MIN_BASELINE_MILLISECONDS);
      expect(growth).toBeLessThan(MAX_GROWTH_FACTOR);
    },
    60_000,
  );
});
