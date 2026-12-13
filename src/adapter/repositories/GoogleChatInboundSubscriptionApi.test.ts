import { GoogleChatInboundSubscriptionApi } from './GoogleChatInboundSubscriptionApi';

describe('GoogleChatInboundSubscriptionApi', () => {
  it.each([
    {
      name: 'keeps an unexpired subscription',
      input: {
        existingName: 'subscriptions/1',
        expiresAtIso: '2026-12-14T00:00:00Z',
        nowIso: '2026-12-13T00:00:00Z',
        marginMinutes: 60,
      },
      expectedCalls: 0,
    },
    {
      name: 'creates when missing',
      input: {
        existingName: null,
        expiresAtIso: null,
        nowIso: '2026-12-13T00:00:00Z',
        marginMinutes: 60,
      },
      expectedCalls: 1,
    },
  ])('$name', async ({ input, expectedCalls }) => {
    const client = {
      subscriptions: {
        create: jest.fn().mockResolvedValue({
          data: {
            name: 'subscriptions/2',
            expireTime: '2026-12-14T00:00:00Z',
          },
        }),
        patch: jest.fn(),
        get: jest.fn(),
      },
    };
    const api = new GoogleChatInboundSubscriptionApi(client, {});
    const result = await api.ensureSubscription(input);
    expect(result.name).toBe(input.existingName ?? 'subscriptions/2');
    expect(client.subscriptions.create).toHaveBeenCalledTimes(expectedCalls);
  });
});
