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

  it('never sends empty ack ids to Pub/Sub', async () => {
    const acknowledge = jest.fn(
      async (input: { requestBody: { ackIds: string[] } }) => {
        if (input.requestBody.ackIds.some((id) => id === ''))
          throw new Error('ackIds must not be empty');
        return {};
      },
    );
    const repository = new GooglePubSubInboundPushSubscription(
      { projects: { subscriptions: { pull: jest.fn(), acknowledge } } },
      {},
    );
    await repository.acknowledge('s', ['']);
    await repository.acknowledge('s', ['', 'a1']);
    expect(acknowledge).toHaveBeenCalledTimes(1);
    expect(acknowledge).toHaveBeenCalledWith({
      subscription: 's',
      requestBody: { ackIds: ['a1'] },
    });
  });
});
