import { GoogleChatInboundSubscriptionApi } from './GoogleChatInboundSubscriptionApi';

const target = {
  targetResource: '//chat.googleapis.com/spaces/-',
  eventType: 'google.workspace.chat.message.v1.created',
  notificationTopicName: 'projects/example/topics/chat',
};
const input = (overrides: Record<string, unknown> = {}) => ({
  existingName: null,
  expiresAtIso: null,
  nowIso: '2026-12-13T00:00:00Z',
  marginMinutes: 60,
  ...target,
  ...overrides,
});
const clientWith = (overrides: Record<string, jest.Mock> = {}) => ({
  subscriptions: {
    create: jest.fn().mockResolvedValue({
      data: { done: true, response: { name: 'subscriptions/2' } },
    }),
    get: jest.fn().mockResolvedValue({
      data: { name: 'subscriptions/2', expireTime: '2026-12-13T04:00:00Z' },
    }),
    list: jest.fn().mockResolvedValue({ data: { subscriptions: [] } }),
    patch: jest.fn().mockResolvedValue({ data: { done: true } }),
    reactivate: jest.fn().mockResolvedValue({ data: { done: true } }),
    ...overrides,
  },
  operations: { get: jest.fn() },
});

describe('GoogleChatInboundSubscriptionApi', () => {
  it('keeps an unexpired subscription without any API call', async () => {
    const client = clientWith();
    const api = new GoogleChatInboundSubscriptionApi(client, {});
    const result = await api.ensureSubscription(
      input({
        existingName: 'subscriptions/1',
        expiresAtIso: '2026-12-14T00:00:00Z',
      }),
    );
    expect(result.name).toBe('subscriptions/1');
    expect(client.subscriptions.create).not.toHaveBeenCalled();
    expect(client.subscriptions.list).not.toHaveBeenCalled();
  });

  it('creates a subscription with the target, event type, topic and resource payload when none exists', async () => {
    const client = clientWith();
    const api = new GoogleChatInboundSubscriptionApi(client, {});
    await expect(api.ensureSubscription(input())).resolves.toEqual({
      name: 'subscriptions/2',
      expireTimeIso: '2026-12-13T04:00:00Z',
    });
    expect(client.subscriptions.list).toHaveBeenCalledWith({
      filter: `event_types:"${target.eventType}"`,
      pageSize: 100,
    });
    expect(client.subscriptions.create).toHaveBeenCalledWith({
      requestBody: {
        targetResource: target.targetResource,
        eventTypes: [target.eventType],
        notificationEndpoint: { pubsubTopic: target.notificationTopicName },
        payloadOptions: { includeResource: true },
      },
    });
  });

  it('renews an existing matching active subscription with the maximum ttl instead of creating a duplicate', async () => {
    const client = clientWith({
      list: jest.fn().mockResolvedValue({
        data: {
          subscriptions: [
            {
              name: 'subscriptions/9',
              state: 'ACTIVE',
              targetResource: target.targetResource,
              notificationEndpoint: {
                pubsubTopic: target.notificationTopicName,
              },
            },
          ],
        },
      }),
      get: jest.fn().mockResolvedValue({
        data: { name: 'subscriptions/9', expireTime: '2026-12-13T04:00:00Z' },
      }),
    });
    const api = new GoogleChatInboundSubscriptionApi(client, {});
    const result = await api.ensureSubscription(input());
    expect(result.name).toBe('subscriptions/9');
    expect(client.subscriptions.patch).toHaveBeenCalledWith({
      name: 'subscriptions/9',
      updateMask: 'ttl',
      requestBody: { ttl: '0s' },
    });
    expect(client.subscriptions.create).not.toHaveBeenCalled();
  });

  it('reactivates a suspended stored subscription before renewing it', async () => {
    const client = clientWith({
      get: jest
        .fn()
        .mockResolvedValueOnce({
          data: { name: 'subscriptions/1', state: 'SUSPENDED' },
        })
        .mockResolvedValue({
          data: { name: 'subscriptions/1', expireTime: '2026-12-13T04:00:00Z' },
        }),
    });
    const api = new GoogleChatInboundSubscriptionApi(client, {});
    await api.ensureSubscription(
      input({
        existingName: 'subscriptions/1',
        expiresAtIso: '2026-12-12T00:00:00Z',
      }),
    );
    expect(client.subscriptions.reactivate).toHaveBeenCalledTimes(1);
    expect(client.subscriptions.patch).toHaveBeenCalledTimes(1);
  });

  it('recreates when the stored subscription no longer exists', async () => {
    const client = clientWith({
      get: jest
        .fn()
        .mockRejectedValueOnce({ response: { status: 404 } })
        .mockResolvedValue({
          data: { name: 'subscriptions/2', expireTime: '2026-12-13T04:00:00Z' },
        }),
    });
    const api = new GoogleChatInboundSubscriptionApi(client, {});
    const result = await api.ensureSubscription(
      input({
        existingName: 'subscriptions/1',
        expiresAtIso: '2026-12-12T00:00:00Z',
      }),
    );
    expect(result.name).toBe('subscriptions/2');
    expect(client.subscriptions.create).toHaveBeenCalledTimes(1);
  });

  it('polls the long-running operation until it is done', async () => {
    const client = clientWith({
      create: jest
        .fn()
        .mockResolvedValue({ data: { name: 'operations/1', done: false } }),
    });
    client.operations.get.mockResolvedValue({
      data: {
        name: 'operations/1',
        done: true,
        response: { name: 'subscriptions/2' },
      },
    });
    const api = new GoogleChatInboundSubscriptionApi(
      client,
      {},
      async () => undefined,
    );
    const result = await api.ensureSubscription(input());
    expect(result.name).toBe('subscriptions/2');
    expect(client.operations.get).toHaveBeenCalledWith({
      name: 'operations/1',
    });
  });

  it('fails when the operation reports an error', async () => {
    const client = clientWith({
      create: jest.fn().mockResolvedValue({
        data: { done: true, error: { message: 'denied' } },
      }),
    });
    const api = new GoogleChatInboundSubscriptionApi(client, {});
    await expect(api.ensureSubscription(input())).rejects.toThrow('denied');
  });

  it('checks the tenth and final poll result before declaring a timeout', async () => {
    const client = clientWith({
      create: jest.fn().mockResolvedValue({
        data: { name: 'operations/1', done: false },
      }),
    });
    client.operations.get.mockResolvedValue({
      data: { name: 'operations/1', done: false },
    });
    client.operations.get
      .mockImplementationOnce(async () => ({
        data: { name: 'operations/1', done: false },
      }))
      .mockImplementationOnce(async () => ({
        data: { name: 'operations/1', done: false },
      }))
      .mockImplementationOnce(async () => ({
        data: { name: 'operations/1', done: false },
      }))
      .mockImplementationOnce(async () => ({
        data: { name: 'operations/1', done: false },
      }))
      .mockImplementationOnce(async () => ({
        data: { name: 'operations/1', done: false },
      }))
      .mockImplementationOnce(async () => ({
        data: { name: 'operations/1', done: false },
      }))
      .mockImplementationOnce(async () => ({
        data: { name: 'operations/1', done: false },
      }))
      .mockImplementationOnce(async () => ({
        data: { name: 'operations/1', done: false },
      }))
      .mockImplementationOnce(async () => ({
        data: { name: 'operations/1', done: false },
      }))
      .mockImplementationOnce(async () => ({
        data: {
          name: 'operations/1',
          done: true,
          response: { name: 'subscriptions/10' },
        },
      }));
    const api = new GoogleChatInboundSubscriptionApi(
      client,
      {},
      async () => undefined,
    );

    await expect(api.ensureSubscription(input())).resolves.toMatchObject({
      name: 'subscriptions/10',
    });
  });
});
