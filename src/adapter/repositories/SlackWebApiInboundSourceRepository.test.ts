import { SlackWebApiInboundSourceRepository } from './SlackWebApiInboundSourceRepository';
describe('SlackWebApiInboundSourceRepository', () => {
  it('builds authenticated paginated requests and maps member channels', async () => {
    const calls: { url: string; authorization: string }[] = [];
    const fetchFunction = jest.fn(async (url: string, init: RequestInit) => {
      calls.push({
        url,
        authorization: String(new Headers(init.headers).get('authorization')),
      });
      return new Response(
        JSON.stringify({
          ok: true,
          channels: [
            { id: 'C1', is_member: true },
            { id: 'C2', is_member: false },
          ],
          response_metadata: { next_cursor: '' },
        }),
        { status: 200 },
      );
    });
    const r = new SlackWebApiInboundSourceRepository({
      botToken: 'SECRET',
      fetchFunction,
    });
    expect(await r.listMemberChannelIds()).toEqual(['C1']);
    expect(calls[0].url).toContain('conversations.list');
    expect(calls[0].url).toContain('types=public_channel%2Cprivate_channel');
    expect(calls[0].authorization).toBe('Bearer SECRET');
  });
  it('hides token and reports Slack and HTTP failures', async () => {
    const slackFailure = new SlackWebApiInboundSourceRepository({
      botToken: 'SECRET',
      fetchFunction: jest.fn(
        async () =>
          new Response(JSON.stringify({ ok: false, error: 'invalid_auth' }), {
            status: 200,
          }),
      ),
    });
    await expect(slackFailure.listMemberChannelIds()).rejects.toThrow(
      'Slack conversations.list failed: invalid_auth',
    );
    await expect(slackFailure.listMemberChannelIds()).rejects.not.toThrow(
      'SECRET',
    );
    const httpFailure = new SlackWebApiInboundSourceRepository({
      botToken: 'SECRET',
      fetchFunction: jest.fn(async () => new Response('', { status: 503 })),
    });
    await expect(httpFailure.listMemberChannelIds()).rejects.toThrow('503');
  });
});
