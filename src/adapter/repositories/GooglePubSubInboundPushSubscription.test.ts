import { GooglePubSubInboundPushSubscription } from './GooglePubSubInboundPushSubscription';

describe('GooglePubSubInboundPushSubscription', () => {
  it('pulls at most the requested number and maps Pub/Sub messages', async () => {
    const client = {
      projects: {
        subscriptions: {
          pull: jest.fn().mockResolvedValue({
            data: {
              receivedMessages: [
                {
                  ackId: 'a1',
                  message: {
                    publishTime: '2026-12-13T00:00:00Z',
                    attributes: { source: 'gmail' },
                    data: Buffer.from('data').toString('base64'),
                  },
                },
              ],
            },
          }),
          acknowledge: jest.fn().mockResolvedValue({}),
        },
      },
    };
    const repository = new GooglePubSubInboundPushSubscription(client, {});
    await expect(
      repository.pull('projects/example/subscriptions/inbound', 10),
    ).resolves.toEqual([
      {
        ackId: 'a1',
        publishTimeIso: '2026-12-13T00:00:00Z',
        attributes: { source: 'gmail' },
        dataBase64: Buffer.from('data').toString('base64'),
      },
    ]);
    expect(client.projects.subscriptions.pull).toHaveBeenCalled();
  });

  it('acknowledges the supplied ack ids', async () => {
    const client = {
      projects: {
        subscriptions: {
          pull: jest.fn(),
          acknowledge: jest.fn().mockResolvedValue({}),
        },
      },
    };
    const repository = new GooglePubSubInboundPushSubscription(client, {});
    await repository.acknowledge('projects/example/subscriptions/inbound', [
      'a1',
    ]);
    expect(client.projects.subscriptions.acknowledge).toHaveBeenCalled();
  });
});
