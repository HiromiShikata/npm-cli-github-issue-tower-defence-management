import {
  hasSummaryCandidateCommentBody,
  OLDER_COMMENT_MAX_PAGES,
  type OlderCommentPage,
  widenSummaryCommentWindow,
} from './summaryCommentWindow';

const NOTICE =
  'Session ended due to API rate limit; returning to Awaiting Workspace without incrementing the consecutive-no-report counter.';
const REPORT = '## エグゼクティブサマリ\n\n- 結論: 完了\n';
const ELAPSED_ONLY = '<!-- tdpm-console-elapsed-time -->';

describe('summaryCommentWindow', () => {
  it('does not fetch older comments when the recent window already holds a candidate', async () => {
    const fetchOlderPage = jest.fn<Promise<OlderCommentPage>, [string]>();
    const bodies = await widenSummaryCommentWindow(
      [REPORT, NOTICE, NOTICE],
      { startCursor: 'c0', hasPreviousPage: true },
      fetchOlderPage,
    );
    expect(bodies).toEqual([REPORT, NOTICE, NOTICE]);
    expect(fetchOlderPage).not.toHaveBeenCalled();
  });

  it('fetches older pages until the newest candidate comment is inside the window', async () => {
    const pages: Record<string, OlderCommentPage> = {
      c10: {
        bodies: [REPORT, NOTICE],
        pageInfo: { startCursor: 'c20', hasPreviousPage: true },
      },
    };
    const fetchOlderPage = jest.fn(async (before: string) => pages[before]);
    const recent = Array.from({ length: 10 }, () => NOTICE);
    const bodies = await widenSummaryCommentWindow(
      recent,
      { startCursor: 'c10', hasPreviousPage: true },
      fetchOlderPage,
    );
    expect(fetchOlderPage.mock.calls).toEqual([['c10']]);
    expect(bodies.slice(0, 2)).toEqual([REPORT, NOTICE]);
    expect(hasSummaryCandidateCommentBody(bodies)).toBe(true);
  });

  it('stops at the page bound when every comment is a notice', async () => {
    const fetchOlderPage = jest.fn(
      async (before: string): Promise<OlderCommentPage> => ({
        bodies: [NOTICE],
        pageInfo: { startCursor: `${before}x`, hasPreviousPage: true },
      }),
    );
    const bodies = await widenSummaryCommentWindow(
      [NOTICE],
      { startCursor: 'start', hasPreviousPage: true },
      fetchOlderPage,
    );
    expect(fetchOlderPage).toHaveBeenCalledTimes(OLDER_COMMENT_MAX_PAGES);
    expect(bodies).toHaveLength(OLDER_COMMENT_MAX_PAGES + 1);
  });

  it.each([
    { name: 'a notice only', bodies: [NOTICE, NOTICE], expected: false },
    {
      name: 'an empty elapsed record only',
      bodies: [ELAPSED_ONLY],
      expected: false,
    },
    {
      name: 'a report among notices',
      bodies: [NOTICE, REPORT],
      expected: true,
    },
  ])('classifies $name', ({ bodies, expected }) => {
    expect(hasSummaryCandidateCommentBody(bodies)).toBe(expected);
  });
});
