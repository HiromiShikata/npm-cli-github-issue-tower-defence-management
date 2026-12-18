import { performance } from 'node:perf_hooks';
import { extractProxyableImageUrlsFromMarkdown } from './consoleImagePrefetch';

const nestedListPattern = Array.from(
  { length: 50 },
  (_value, index) => `${' '.repeat(index)}- x`,
).join('\n');
const nestedListInput = nestedListPattern
  .repeat(Math.ceil(200_000 / nestedListPattern.length))
  .slice(0, 200_000);

describe('extractProxyableImageUrlsFromMarkdown performance', () => {
  it.each([
    ['long runs of [', '['.repeat(200_000)],
    ['long runs of !', '!'.repeat(200_000)],
    ['long runs of (', '('.repeat(200_000)],
    ['long runs of spaces', ' '.repeat(200_000)],
    ['![ repeated', '!['.repeat(100_000)],
    ['reference definitions', '[x]: '.repeat(40_000)],
    ['unordered list markers', '- x\n'.repeat(50_000)],
    ['ordered list markers', '1. x\n'.repeat(40_000)],
    ['underline markers', '=\n'.repeat(100_000)],
    ['nested lists', nestedListInput],
    ['HTML img prefixes', '<img '.repeat(40_000)],
    ['unclosed markdown images', '![a]('.repeat(40_000)],
    ['long reference destination', `[a]: ${'x'.repeat(199_995)}`],
  ])(
    '%s completes within the budget',
    async (_name, markdown) => {
      extractProxyableImageUrlsFromMarkdown('warm-up');
      const startedAt = performance.now();
      extractProxyableImageUrlsFromMarkdown(markdown);
      const elapsedMilliseconds = performance.now() - startedAt;
      expect(elapsedMilliseconds).toBeLessThan(200);
    },
    10_000,
  );
});
