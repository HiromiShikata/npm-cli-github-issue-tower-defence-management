import { SlackWebApiInboundSourceRepository } from './SlackWebApiInboundSourceRepository';
describe('SlackWebApiInboundSourceRepository', () => {
  it('builds authenticated paginated requests and maps member channels', async () => {
    const calls: { url: string; authorization: string }[] = [];
    const fetchFunction = jest.fn(async (url: string, init: RequestInit) => {
      calls.push({
        url,
        authorization: String(new Headers(init.headers).get('authorization')),
      });
      const isFirstPage = calls.length === 1;
      return new Response(
        JSON.stringify({
          ok: true,
          channels: isFirstPage ? [{ id: 'C1' }] : [{ id: 'C2' }],
          response_metadata: { next_cursor: isFirstPage ? 'next' : '' },
        }),
        { status: 200 },
      );
    });
    const r = new SlackWebApiInboundSourceRepository({
      botToken: 'SECRET',
      channelTypes: ['private_channel'],
      fetchFunction,
    });
    expect(await r.listMemberChannelIds()).toEqual(['C1', 'C2']);
    expect(calls[0].url).toContain('users.conversations');
    expect(calls[0].url).toContain('types=private_channel');
    expect(calls[0].url).toContain('exclude_archived=true');
    expect(calls[0].url).toContain('limit=200');
    expect(calls[1].url).toContain('types=private_channel');
    expect(calls[1].url).toContain('cursor=next');
    expect(calls[0].authorization).toBe('Bearer SECRET');
  });
  it('hides token and reports Slack and HTTP failures', async () => {
    const slackFailure = new SlackWebApiInboundSourceRepository({
      botToken: 'SECRET',
      channelTypes: ['private_channel'],
      fetchFunction: jest.fn(
        async () =>
          new Response(JSON.stringify({ ok: false, error: 'invalid_auth' }), {
            status: 200,
          }),
      ),
    });
    await expect(slackFailure.listMemberChannelIds()).rejects.toThrow(
      'Slack users.conversations failed: invalid_auth',
    );
    await expect(slackFailure.listMemberChannelIds()).rejects.not.toThrow(
      'SECRET',
    );
    const httpFailure = new SlackWebApiInboundSourceRepository({
      botToken: 'SECRET',
      channelTypes: ['private_channel'],
      fetchFunction: jest.fn(async () => new Response('', { status: 503 })),
    });
    await expect(httpFailure.listMemberChannelIds()).rejects.toThrow('503');
  });

  it('reads history that finishes within ten pages', async () => {
    let page = 0;
    const repository = new SlackWebApiInboundSourceRepository({
      botToken: 'SECRET',
      channelTypes: ['private_channel'],
      fetchFunction: jest.fn(async () => {
        page += 1;
        return new Response(
          JSON.stringify({
            ok: true,
            messages: [
              { ts: `170000000${page}.000000`, text: 'message', user: 'U1' },
            ],
            response_metadata: { next_cursor: page === 2 ? '' : 'next' },
          }),
          { status: 200 },
        );
      }),
    });
    await expect(
      repository.readChannelHistorySince('C1', '1700000000.000000'),
    ).resolves.toHaveLength(2);
  });

  it('fails loudly when history has more than ten pages', async () => {
    const fetchFunction = jest.fn(
      async () =>
        new Response(
          JSON.stringify({
            ok: true,
            messages: [],
            response_metadata: { next_cursor: 'secret-cursor' },
          }),
          { status: 200 },
        ),
    );
    const repository = new SlackWebApiInboundSourceRepository({
      botToken: 'SECRET',
      channelTypes: ['private_channel'],
      fetchFunction,
    });
    let rejection: unknown = null;
    try {
      await repository.readChannelHistorySince('C1', '1700000000.000000');
    } catch (error) {
      rejection = error;
    }
    expect(rejection).toBeInstanceOf(Error);
    if (rejection instanceof Error) {
      expect(rejection.message).toContain('conversations.history');
      expect(rejection.message).toContain('more than 10 pages');
      expect(rejection.message).not.toContain('secret-cursor');
    }
    expect(fetchFunction).toHaveBeenCalledTimes(10);
  });

  it('fails loudly when member channels have more than twenty pages', async () => {
    const fetchFunction = jest.fn(
      async () =>
        new Response(
          JSON.stringify({
            ok: true,
            channels: [{ id: 'C1' }],
            response_metadata: { next_cursor: 'secret-cursor' },
          }),
          { status: 200 },
        ),
    );
    const repository = new SlackWebApiInboundSourceRepository({
      botToken: 'SECRET',
      channelTypes: ['private_channel'],
      fetchFunction,
    });

    let rejection: unknown = null;
    try {
      await repository.listMemberChannelIds();
    } catch (error) {
      rejection = error;
    }
    expect(rejection).toBeInstanceOf(Error);
    if (rejection instanceof Error) {
      expect(rejection.message).toContain('users.conversations');
      expect(rejection.message).toContain('more than 20 pages');
    }
    expect(fetchFunction).toHaveBeenCalledTimes(20);
  });
});
