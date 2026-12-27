import { newCommentCountSinceBaseline } from './newCommentNotice';

describe('newCommentCountSinceBaseline', () => {
  it.each([
    {
      name: 'no baseline while the reply is empty',
      baselineCount: null,
      commentCount: 5,
      expected: 0,
    },
    {
      name: 'no new comment when the count equals the baseline',
      baselineCount: 3,
      commentCount: 3,
      expected: 0,
    },
    {
      name: 'counts comments added after the baseline',
      baselineCount: 3,
      commentCount: 5,
      expected: 2,
    },
    {
      name: 'never reports a negative count when comments shrink',
      baselineCount: 5,
      commentCount: 3,
      expected: 0,
    },
  ])('$name', ({ baselineCount, commentCount, expected }) => {
    expect(newCommentCountSinceBaseline(baselineCount, commentCount)).toBe(
      expected,
    );
  });
});
