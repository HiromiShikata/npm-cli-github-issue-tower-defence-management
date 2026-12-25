import { GmailInboundApi } from './GmailInboundApi';

describe('GmailInboundApi sent recipients', () => {
  it('requests To metadata and returns unique lowercase recipients in header order', async () => {
    const threadsGet = jest.fn().mockResolvedValue({
      data: {
        messages: [
          {
            id: 'sent-1',
            internalDate: '1798096731000',
            labelIds: ['SENT'],
            payload: {
              headers: [
                {
                  name: 'To',
                  value:
                    'Alice <Alice@Example.com>, bob@example.net, alice@example.com',
                },
              ],
            },
          },
          {
            id: 'inbound-1',
            internalDate: '1798096732000',
            labelIds: ['INBOX'],
            payload: {
              headers: [
                { name: 'To', value: 'ignored@example.org' },
              ],
            },
          },
          {
            id: 'sent-2',
            internalDate: '1798096733000',
            labelIds: ['SENT'],
            payload: { headers: [{ name: 'Subject', value: 'No recipient' }] },
          },
        ],
      },
    });
    const client = {
      users: {
        threads: { get: threadsGet },
        history: { list: jest.fn() },
        messages: { list: jest.fn(), get: jest.fn(), modify: jest.fn() },
        getProfile: jest.fn(),
        labels: { list: jest.fn(), create: jest.fn() },
        watch: jest.fn(),
      },
    };

    await expect(
      new GmailInboundApi(client, {}).listSentMessagesInThread('thread-1'),
    ).resolves.toEqual([
      {
        sentMessageId: 'sent-1',
        sentAtIso: '2026-12-24T07:18:51.000Z',
        recipientAddresses: ['alice@example.com', 'bob@example.net'],
      },
      {
        sentMessageId: 'sent-2',
        sentAtIso: '2026-12-24T07:18:53.000Z',
        recipientAddresses: [],
      },
    ]);
    expect(threadsGet).toHaveBeenCalledWith({
      userId: 'me',
      id: 'thread-1',
      format: 'metadata',
      metadataHeaders: ['To'],
    });
  });
});
