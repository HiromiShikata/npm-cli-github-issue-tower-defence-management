import { GmailInboundApi } from './GmailInboundApi';

const gmailMessageResource = {
  id: 'm1',
  threadId: 't1',
  internalDate: '1734048000000',
  labelIds: [],
  payload: { headers: [] },
};

describe('GmailInboundApi', () => {
  it('maps history.list messageAdded records and returns historyExpired for 404', async () => {
    const client = {
      users: {
        history: {
          list: jest.fn().mockResolvedValue({
            data: {
              historyId: 'h2',
              history: [{ messagesAdded: [{ message: { id: 'm1' } }] }],
            },
          }),
        },
        messages: { list: jest.fn(), get: jest.fn(), modify: jest.fn() },
        getProfile: jest.fn(),
        labels: { list: jest.fn(), create: jest.fn() },
        watch: jest.fn(),
      },
    };
    const api = new GmailInboundApi(client, {});
    await expect(api.listHistoryMessageIds('h1')).resolves.toEqual({
      kind: 'ok',
      historyId: 'h2',
      messageIds: ['m1'],
    });
    client.users.history.list.mockRejectedValueOnce({
      response: { status: 404 },
    });
    await expect(api.listHistoryMessageIds('h1')).resolves.toEqual({
      kind: 'historyExpired',
    });
  });

  it('maps message data and sends label modifications', async () => {
    const client = {
      users: {
        history: { list: jest.fn() },
        messages: {
          get: jest.fn().mockResolvedValue({ data: gmailMessageResource }),
          modify: jest.fn().mockResolvedValue({}),
        },
        labels: {
          list: jest.fn().mockResolvedValue({
            data: { labels: [{ id: 'l1', name: 'recorded' }] },
          }),
          create: jest.fn(),
        },
        watch: jest
          .fn()
          .mockResolvedValue({ data: { expiration: '1734048000000' } }),
      },
    };
    const api = new GmailInboundApi(client, {});
    await expect(api.getMessage('m1')).resolves.toEqual(gmailMessageResource);
    await api.addLabel('m1', 'l1');
    expect(client.users.messages.modify).toHaveBeenCalled();
  });

  it('returns null for a message that no longer exists', async () => {
    const client = {
      users: {
        history: { list: jest.fn() },
        messages: {
          get: jest
            .fn()
            .mockRejectedValue({ response: { status: 404 }, message: 'gone' }),
          modify: jest.fn(),
        },
        labels: { list: jest.fn(), create: jest.fn() },
        watch: jest.fn(),
      },
    };
    const api = new GmailInboundApi(client, {});
    await expect(api.getMessage('m1')).resolves.toBeNull();
  });

  it('caches label ids after the first lookup and drops the cache when labelling fails', async () => {
    const client = {
      users: {
        history: { list: jest.fn() },
        messages: {
          get: jest.fn(),
          modify: jest.fn().mockRejectedValueOnce(new Error('gone')),
        },
        labels: {
          list: jest.fn().mockResolvedValue({
            data: { labels: [{ id: 'l1', name: 'recorded' }] },
          }),
          create: jest.fn(),
        },
        watch: jest.fn(),
      },
    };
    const api = new GmailInboundApi(client, {});
    await api.ensureLabelIds(['recorded']);
    await api.ensureLabelIds(['recorded']);
    expect(client.users.labels.list).toHaveBeenCalledTimes(1);
    await expect(api.addLabel('m1', 'l1')).rejects.toThrow('gone');
    await api.ensureLabelIds(['recorded']);
    expect(client.users.labels.list).toHaveBeenCalledTimes(2);
  });
});
