import { SlackWebApiInboundUserSourceRepository } from './SlackWebApiInboundUserSourceRepository';

describe('SlackWebApiInboundUserSourceRepository', () => {
  it('drains more than five mention-search pages when the cursor is held behind the window', async () => {
    const matches = Array.from({ length: 600 }, (_, index) => ({
      ts: `${1600 - index}.000000`,
      user: 'U_OTHER',
      text: `mention ${index}`,
      channel: { id: 'C_VISIBLE' },
    }));
    const fetchFunction = jest.fn(async (url: string) => {
      const page = Number(new URL(url).searchParams.get('page'));
      const pageMatches = matches.slice((page - 1) * 100, page * 100);
      return new Response(
        JSON.stringify({
          ok: true,
          messages: { matches: pageMatches, paging: { pages: 6 } },
        }),
      );
    });
    const repository = new SlackWebApiInboundUserSourceRepository({
      userToken: 'xoxp-test',
      fetchFunction,
    });

    const hits = await repository.searchMentionsSince('U_SELF', '1000');

    expect(hits).toHaveLength(600);
    expect(fetchFunction).toHaveBeenCalledTimes(6);
  });
});
