import { GmailInboundApi } from './GmailInboundApi';

describe('GmailInboundApi', () => {
  it('maps history.list messageAdded records and returns historyExpired for 404', async () => {
    const client = { users: { history: { list: jest.fn().mockResolvedValue({ data: { historyId: 'h2', history: [{ messagesAdded: [{ message: { id: 'm1' } }] }] } }) } } };
    const api = new GmailInboundApi(client as never, {} as never);
    await expect(api.listHistoryMessageIds('h1')).resolves.toEqual({ kind: 'ok', historyId: 'h2', messageIds: ['m1'] });
    client.users.history.list.mockRejectedValueOnce({ response: { status: 404 } });
    await expect(api.listHistoryMessageIds('h1')).resolves.toEqual({ kind: 'historyExpired' });
  });

  it('maps message data and sends label modifications', async () => {
    const client = { users: { messages: { get: jest.fn().mockResolvedValue({ data: { id: 'm1' } }), modify: jest.fn().mockResolvedValue({}) }, labels: { list: jest.fn().mockResolvedValue({ data: { labels: [{ id: 'l1', name: 'recorded' }] } }), create: jest.fn() }, watch: jest.fn().mockResolvedValue({ data: { expiration: '1734048000000' } }) } };
    const api = new GmailInboundApi(client as never, {} as never);
    await expect(api.getMessage('m1')).resolves.toEqual({ id: 'm1' });
    await api.addLabel('m1', 'l1');
    expect(client.users.messages.modify).toHaveBeenCalled();
  });
});
