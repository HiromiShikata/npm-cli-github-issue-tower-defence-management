import {
  hasSummaryCandidateCommentBody,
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

  it('reads older pages until a candidate is found, however deep it is', async () => {
    const olderPageCount = 25;
    const pages: Record<string, OlderCommentPage> = {};
    for (let page = 0; page < olderPageCount; page++) {
      const before = `c${(page + 1) * 10}`;
      pages[before] = {
        bodies: page === olderPageCount - 1 ? [REPORT] : [NOTICE],
        pageInfo: {
          startCursor: `c${(page + 2) * 10}`,
          hasPreviousPage: true,
        },
      };
    }
    const fetchOlderPage = jest.fn(async (before: string) => pages[before]);
    const bodies = await widenSummaryCommentWindow(
      Array.from({ length: 10 }, () => NOTICE),
      { startCursor: 'c10', hasPreviousPage: true },
      fetchOlderPage,
    );
    expect(fetchOlderPage).toHaveBeenCalledTimes(olderPageCount);
    expect(bodies[0]).toBe(REPORT);
    expect(hasSummaryCandidateCommentBody(bodies)).toBe(true);
  });

  it('reads the whole history when every older comment is a notice, as the full-history summary does', async () => {
    const olderPageCount = 12;
    let pagesRead = 0;
    const fetchOlderPage = jest.fn(
      async (before: string): Promise<OlderCommentPage> => {
        pagesRead += 1;
        return {
          bodies: [NOTICE],
          pageInfo: {
            startCursor: `${before}x`,
            hasPreviousPage: pagesRead < olderPageCount,
          },
        };
      },
    );
    const bodies = await widenSummaryCommentWindow(
      [NOTICE],
      { startCursor: 'start', hasPreviousPage: true },
      fetchOlderPage,
    );
    expect(fetchOlderPage).toHaveBeenCalledTimes(olderPageCount);
    expect(bodies).toHaveLength(olderPageCount + 1);
  });

  it('stops without a further request when no older comment page exists and only notices remain', async () => {
    const fetchOlderPage = jest.fn(
      async (before: string): Promise<OlderCommentPage> => ({
        bodies: [NOTICE],
        pageInfo: { startCursor: `${before}x`, hasPreviousPage: false },
      }),
    );
    const bodies = await widenSummaryCommentWindow(
      [NOTICE],
      { startCursor: 'start', hasPreviousPage: true },
      fetchOlderPage,
    );
    expect(fetchOlderPage).toHaveBeenCalledTimes(1);
    expect(bodies).toEqual([NOTICE, NOTICE]);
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
