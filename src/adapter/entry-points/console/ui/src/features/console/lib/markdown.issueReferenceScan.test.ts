import { renderMarkdownToSafeHtml } from './markdown';

const repositoryContext = { owner: 'current-owner', repo: 'current-repo' };

describe('renderMarkdownToSafeHtml issue references', () => {
  it.each([
    [
      'same repository issue reference',
      '#123',
      '<p><a href="https://github.com/current-owner/current-repo/issues/123" target="_blank" rel="noopener noreferrer">#123</a></p>\n',
    ],
    [
      'cross repository issue reference',
      'owner/repo#123',
      '<p><a href="https://github.com/owner/repo/issues/123" target="_blank" rel="noopener noreferrer">owner/repo#123</a></p>\n',
    ],
    ['embedded issue reference', 'abc#1', '<p>abc#1</p>\n'],
    [
      'URL issue fragment',
      'http://x/#1',
      '<p><a href="http://x/#1" target="_blank" rel="noopener noreferrer">http://x/#1</a></p>\n',
    ],
    ['email issue fragment', 'foo@bar#1', '<p>foo@bar#1</p>\n'],
    ['inline code issue reference', '`#123`', '<p><code>#123</code></p>\n'],
    [
      'fenced code issue references',
      '```\n#123\nowner/repo#123\n```',
      '<pre><code>#123\nowner/repo#123\n</code></pre>\n',
    ],
    [
      'mixed issue references and non references',
      'See #123 and owner/repo#123, but abc#1 and foo@bar#1.',
      '<p>See <a href="https://github.com/current-owner/current-repo/issues/123" target="_blank" rel="noopener noreferrer">#123</a> and <a href="https://github.com/owner/repo/issues/123" target="_blank" rel="noopener noreferrer">owner/repo#123</a>, but abc#1 and foo@bar#1.</p>\n',
    ],
    [
      'URL and same repository issue reference',
      'Visit http://x/#1 and then #123.',
      '<p>Visit <a href="http://x/#1" target="_blank" rel="noopener noreferrer">http://x/#1</a> and then <a href="https://github.com/current-owner/current-repo/issues/123" target="_blank" rel="noopener noreferrer">#123</a>.</p>\n',
    ],
  ])('%s', (_name, source, expected) => {
    expect(renderMarkdownToSafeHtml(source, repositoryContext)).toBe(expected);
  });
});

describe('renderMarkdownToSafeHtml issue reference scan performance', () => {
  it.each([
    ['word characters', 'a'.repeat(100_000)],
    ['word characters with punctuation', `${'a.'.repeat(50_000)}`],
    [
      'a slash without an issue number',
      `${'a'.repeat(50_000)}/${'a'.repeat(49_999)}`,
    ],
  ])('renders %s in under one second', (_name, source) => {
    const startedAt = performance.now();
    renderMarkdownToSafeHtml(source, repositoryContext);
    const elapsedMilliseconds = performance.now() - startedAt;

    expect(elapsedMilliseconds).toBeLessThan(1000);
  });
});
