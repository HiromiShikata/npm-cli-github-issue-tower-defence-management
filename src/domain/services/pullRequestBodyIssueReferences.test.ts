import { issueUrlsMentionedByPullRequestBody } from './pullRequestBodyIssueReferences';

describe('issueUrlsMentionedByPullRequestBody', () => {
  const pullRequestUrl = 'https://github.com/own/repo/pull/9';
  const cases: {
    name: string;
    body: string | null;
    expected: string[];
  }[] = [
    { name: 'null body', body: null, expected: [] },
    { name: 'empty body', body: '', expected: [] },
    {
      name: 'a Ref line with a full issue URL of another repository',
      body: 'Ref https://github.com/HiromiShikata/umino-corporait-operation/issues/37121\n\n## Change',
      expected: [
        'https://github.com/HiromiShikata/umino-corporait-operation/issues/37121',
      ],
    },
    {
      name: 'a closing keyword with the shorthand number in the pull request repository',
      body: 'Fixes #12 and also see #13',
      expected: [
        'https://github.com/own/repo/issues/12',
        'https://github.com/own/repo/issues/13',
      ],
    },
    {
      name: 'an owner/repo#N reference',
      body: 'Closes other/thing#7',
      expected: ['https://github.com/other/thing/issues/7'],
    },
    {
      name: 'the same issue mentioned twice is listed once',
      body: 'Ref https://github.com/a/b/issues/1\nCloses a/b#1',
      expected: ['https://github.com/a/b/issues/1'],
    },
    {
      name: 'a pull request URL and an anchor are not issue mentions',
      body: 'see https://github.com/a/b/pull/5 and https://github.com/a/b/issues/3#issuecomment-1 and &#39;',
      expected: ['https://github.com/a/b/issues/3'],
    },
    {
      name: 'a number in a word and a URL fragment are not shorthand mentions',
      body: 'abc#12 https://github.com/a/b/issues/4#comment-12',
      expected: ['https://github.com/a/b/issues/4'],
    },
    {
      name: 'mentions in markdown list items are recognized',
      body: '- Ref owner/repo#14\n- Closes #15',
      expected: [
        'https://github.com/owner/repo/issues/14',
        'https://github.com/own/repo/issues/15',
      ],
    },
  ];

  it.each(cases)('$name', ({ body, expected }) => {
    expect(issueUrlsMentionedByPullRequestBody(pullRequestUrl, body)).toEqual(
      expected,
    );
  });
});
