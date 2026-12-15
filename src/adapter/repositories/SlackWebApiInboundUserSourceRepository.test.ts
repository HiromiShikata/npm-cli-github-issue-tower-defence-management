import { SlackWebApiInboundUserSourceRepository } from './SlackWebApiInboundUserSourceRepository';
import { requestSlackWebApi } from './SlackWebApiRequest';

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

  it('sends the cookie on every user-source request only when configured (table-driven)', async () => {
    const rows: {
      cookie: string | undefined;
      expectedHeader: string | null;
    }[] = [
      { cookie: 'encoded-cookie', expectedHeader: 'd=encoded-cookie' },
      { cookie: undefined, expectedHeader: null },
    ];
    for (const row of rows) {
      const headers: (string | null)[] = [];
      const fetchFunction = jest.fn(async (url: string, init: RequestInit) => {
        headers.push(new Headers(init.headers).get('cookie'));
        const method = new URL(url).pathname.replace('/api/', '');
        if (method === 'auth.test')
          return new Response(JSON.stringify({ ok: true, user_id: 'U_SELF' }));
        if (method === 'conversations.list')
          return new Response(JSON.stringify({ ok: true, channels: [] }));
        if (method === 'conversations.history')
          return new Response(JSON.stringify({ ok: true, messages: [] }));
        return new Response(
          JSON.stringify({ ok: true, messages: { matches: [] } }),
        );
      });
      const repository = new SlackWebApiInboundUserSourceRepository({
        userToken: 'token',
        ...(row.cookie === undefined ? {} : { userTokenCookie: row.cookie }),
        fetchFunction,
      });

      await repository.resolveUserId();
      await repository.listDirectConversationIds();
      await repository.readChannelHistorySince('C_TEST', '0');
      await repository.searchMentionsSince('U_SELF', null);

      expect(headers).toHaveLength(4);
      expect(headers).toEqual(
        Array.from({ length: 4 }, () => row.expectedHeader),
      );
    }
  });

  it('does not expose a cookie in a Slack request error', async () => {
    const cookie = 'encoded-cookie';
    const error = await requestSlackWebApi({
      token: 'token',
      cookie,
      method: 'auth.test',
      params: {},
      fetchFunction: async () =>
        new Response(JSON.stringify({ ok: false, error: 'invalid_auth' })),
    }).catch((caughtError: unknown) => caughtError);
    expect(String(error)).toContain('invalid_auth');
    expect(String(error)).not.toContain(cookie);
  });
});
