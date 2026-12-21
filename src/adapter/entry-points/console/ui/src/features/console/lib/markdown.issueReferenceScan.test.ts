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
    [
      'non-linked hash before slash reference',
      'bug#1/repo#2 ok',
      '<p>bug#1/repo#2 ok</p>\n',
    ],
    ['empty repository part', '1/#1', '<p>1/#1</p>\n'],
    [
      'adjacent issue references',
      'a/b#1#2',
      '<p><a href="https://github.com/a/b/issues/1" target="_blank" rel="noopener noreferrer">a/b#1</a><a href="https://github.com/current-owner/current-repo/issues/2" target="_blank" rel="noopener noreferrer">#2</a></p>\n',
    ],
    [
      'slash after issue reference',
      'x/y#1/z#2',
      '<p><a href="https://github.com/x/y/issues/1" target="_blank" rel="noopener noreferrer">x/y#1</a>/z#2</p>\n',
    ],
    [
      'linked and non-linked references',
      'owner/repo#12 and bug#3/other#4',
      '<p><a href="https://github.com/owner/repo/issues/12" target="_blank" rel="noopener noreferrer">owner/repo#12</a> and bug#3/other#4</p>\n',
    ],
    ['nested path before issue reference', '1/1/a#1', '<p>1/1/a#1</p>\n'],
    [
      'punctuated repository reference',
      'a.b-c/d_e#9',
      '<p><a href="https://github.com/a.b-c/d_e/issues/9" target="_blank" rel="noopener noreferrer">a.b-c/d_e#9</a></p>\n',
    ],
    [
      'hash before repository reference',
      '#1/repo#2',
      '<p><a href="https://github.com/current-owner/current-repo/issues/1" target="_blank" rel="noopener noreferrer">#1</a>/repo#2</p>\n',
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
    renderMarkdownToSafeHtml(source, repositoryContext);
    const elapsedMilliseconds = Math.min(
      ...Array.from({ length: 5 }, () => {
        const startedAt = performance.now();
        renderMarkdownToSafeHtml(source, repositoryContext);
        return performance.now() - startedAt;
      }),
    );

    expect(elapsedMilliseconds).toBeLessThan(1000);
  });
});
