import { GmailInboundApi } from './GmailInboundApi';

declare module './GmailInboundApi' {
  interface GmailInboundApi {
    listSentMessagesInThread(threadId: string): Promise<unknown>;
  }
}

const gmailMessageResource = {
  id: 'm1',
  threadId: 't1',
  internalDate: '1734048000000',
  labelIds: [],
  payload: { headers: [] },
};

describe('GmailInboundApi', () => {
  it('collects messagesAdded ids from every history page without restricting history types', async () => {
    const historyList = jest
      .fn()
      .mockResolvedValueOnce({
        data: {
          historyId: 'h2',
          nextPageToken: 'next',
          history: [
            {
              messages: [{ id: 'm1' }, { id: 'm2' }],
              messagesAdded: [
                { message: { id: 'm2' } },
                { message: { id: 'm3' } },
                { message: { id: 'm3' } },
              ],
              labelsAdded: [{ message: { id: 'm5' }, labelIds: ['INBOX'] }],
              labelsRemoved: [{ message: { id: 'm6' }, labelIds: ['SPAM'] }],
            },
          ],
        },
      })
      .mockResolvedValueOnce({
        data: {
          historyId: 'h3',
          history: [
            {
              messages: [
                { id: 'm3' },
                { id: 'm4' },
                { id: 'm5' },
                { id: 'm6' },
              ],
              labelsAdded: [{ message: { id: 'm5' }, labelIds: ['INBOX'] }],
              labelsRemoved: [{ message: { id: 'm6' }, labelIds: ['SPAM'] }],
            },
          ],
        },
      });
    const client = {
      users: {
        threads: { get: jest.fn() },
        history: { list: historyList },
        messages: { list: jest.fn(), get: jest.fn(), modify: jest.fn() },
        getProfile: jest.fn(),
        labels: { list: jest.fn(), create: jest.fn() },
        watch: jest.fn(),
      },
    };
    const api = new GmailInboundApi(client, {});

    await expect(api.listHistoryMessageIds('h1')).resolves.toEqual({
      kind: 'ok',
      historyId: 'h3',
      messageIds: ['m2', 'm3'],
      otherMessageIds: ['m1', 'm4', 'm5', 'm6'],
    });
    expect(historyList).toHaveBeenNthCalledWith(1, {
      userId: 'me',
      startHistoryId: 'h1',
      pageToken: undefined,
    });
    expect(historyList).toHaveBeenNthCalledWith(2, {
      userId: 'me',
      startHistoryId: 'h1',
      pageToken: 'next',
    });
    expect(JSON.stringify(historyList.mock.calls)).not.toContain(
      'historyTypes',
    );
  });

  it('does not list messages from history records that change labels', async () => {
    const client = {
      users: {
        threads: { get: jest.fn() },
        history: {
          list: jest.fn().mockResolvedValue({
            data: {
              historyId: 'h2',
              history: [
                {
                  labelsRemoved: [
                    { message: { id: 'm9' }, labelIds: ['UNREAD'] },
                  ],
                  messages: [{ id: 'm9' }],
                },
                {
                  labelsAdded: [
                    { message: { id: 'm10' }, labelIds: ['STARRED'] },
                  ],
                  messages: [{ id: 'm10' }],
                },
              ],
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
      messageIds: [],
      otherMessageIds: ['m9', 'm10'],
    });
  });

  it('keeps label changes in otherMessageIds while messagesAdded stays in messageIds', async () => {
    const client = {
      users: {
        threads: { get: jest.fn() },
        history: {
          list: jest.fn().mockResolvedValue({
            data: {
              historyId: 'h2',
              history: [
                {
                  messagesAdded: [{ message: { id: 'added' } }],
                  labelsAdded: [
                    { message: { id: 'inbox-label' }, labelIds: ['INBOX'] },
                  ],
                  labelsRemoved: [
                    { message: { id: 'spam-label' }, labelIds: ['SPAM'] },
                  ],
                },
              ],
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
      messageIds: ['added'],
      otherMessageIds: ['inbox-label', 'spam-label'],
    });
  });

  it('excludes every history message whose message record carries the DRAFT label', async () => {
    const client = {
      users: {
        threads: { get: jest.fn() },
        history: {
          list: jest.fn().mockResolvedValue({
            data: {
              historyId: 'h2',
              history: [
                {
                  messagesAdded: [
                    { message: { id: 'kept-added', labelIds: ['INBOX'] } },
                    { message: { id: 'draft-added', labelIds: ['DRAFT'] } },
                    {
                      message: {
                        id: 'draft-cross-record',
                        labelIds: ['DRAFT'],
                      },
                    },
                  ],
                  messages: [
                    { id: 'kept-message', labelIds: ['INBOX'] },
                    { id: 'draft-message', labelIds: ['DRAFT'] },
                    { id: 'draft-cross-record', labelIds: ['INBOX'] },
                  ],
                  labelsAdded: [
                    {
                      message: {
                        id: 'kept-label-added',
                        labelIds: ['INBOX'],
                      },
                      labelIds: ['INBOX'],
                    },
                    {
                      message: {
                        id: 'draft-label-added',
                        labelIds: ['DRAFT'],
                      },
                      labelIds: ['DRAFT'],
                    },
                  ],
                  labelsRemoved: [
                    {
                      message: {
                        id: 'kept-label-removed',
                        labelIds: ['INBOX'],
                      },
                      labelIds: ['TRASH'],
                    },
                    {
                      message: {
                        id: 'draft-label-removed',
                        labelIds: ['DRAFT'],
                      },
                      labelIds: ['DRAFT'],
                    },
                  ],
                },
              ],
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
      messageIds: ['kept-added'],
      otherMessageIds: [
        'kept-message',
        'kept-label-added',
        'kept-label-removed',
      ],
    });
  });

  it('excludes drafts from the history-expired message search', async () => {
    const messagesList = jest
      .fn()
      .mockResolvedValueOnce({
        data: {
          messages: [{ id: 'm1' }],
          nextPageToken: 'next',
        },
      })
      .mockResolvedValueOnce({ data: { messages: [{ id: 'm2' }] } });
    const client = {
      users: {
        threads: { get: jest.fn() },
        history: { list: jest.fn() },
        messages: { list: messagesList, get: jest.fn(), modify: jest.fn() },
        getProfile: jest.fn(),
        labels: { list: jest.fn(), create: jest.fn() },
        watch: jest.fn(),
      },
    };
    const api = new GmailInboundApi(client, {});

    await expect(
      api.listMessageIdsSince('2026-12-13T00:00:00Z'),
    ).resolves.toEqual(['m1', 'm2']);
    expect(messagesList).toHaveBeenNthCalledWith(1, {
      userId: 'me',
      q: 'after:1797120000 -in:drafts',
      pageToken: undefined,
    });
    expect(messagesList).toHaveBeenNthCalledWith(2, {
      userId: 'me',
      q: 'after:1797120000 -in:drafts',
      pageToken: 'next',
    });
  });

  it('does not list an old message seen only in messages or label-change history records, but lists a messagesAdded message', async () => {
    const client = {
      users: {
        threads: { get: jest.fn() },
        history: {
          list: jest.fn().mockResolvedValue({
            data: {
              historyId: 'h2',
              history: [
                { messages: [{ id: 'old1' }] },
                {
                  labelsAdded: [
                    {
                      message: { id: 'old1' },
                      labelIds: ['STARRED'],
                    },
                  ],
                  messages: [{ id: 'old1' }],
                },
                { messagesAdded: [{ message: { id: 'new1' } }] },
              ],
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
      messageIds: ['new1'],
      otherMessageIds: ['old1'],
    });
  });

  it('maps history.list messageAdded records and returns historyExpired for 404', async () => {
    const client = {
      users: {
        threads: { get: jest.fn() },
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
      otherMessageIds: [],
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
        threads: { get: jest.fn() },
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

  it('decodes base64url attachment data into bytes', async () => {
    const attachmentBytes = Buffer.from('synthetic attachment');
    const client = {
      users: {
        threads: { get: jest.fn() },
        history: { list: jest.fn() },
        messages: {
          list: jest.fn(),
          get: jest.fn(),
          modify: jest.fn(),
          attachments: {
            get: jest.fn().mockResolvedValue({
              data: { data: attachmentBytes.toString('base64url') },
            }),
          },
        },
        getProfile: jest.fn(),
        labels: { list: jest.fn(), create: jest.fn() },
        watch: jest.fn(),
      },
    };
    const api = new GmailInboundApi(client, {});

    await expect(
      api.getAttachment('message-1', 'attachment-1'),
    ).resolves.toEqual(attachmentBytes);
    expect(client.users.messages.attachments.get).toHaveBeenCalledWith({
      userId: 'me',
      messageId: 'message-1',
      id: 'attachment-1',
    });
  });

  it('returns null for a message that no longer exists', async () => {
    const client = {
      users: {
        threads: { get: jest.fn() },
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

  it('propagates a non-404 message read error', async () => {
    const client = {
      users: {
        threads: { get: jest.fn() },
        history: { list: jest.fn() },
        messages: {
          get: jest.fn().mockRejectedValue({
            response: { status: 503 },
            message: 'temporary outage',
          }),
          modify: jest.fn(),
        },
        labels: { list: jest.fn(), create: jest.fn() },
        watch: jest.fn(),
      },
    };
    const api = new GmailInboundApi(client, {});

    await expect(api.getMessage('m1')).rejects.toMatchObject({
      response: { status: 503 },
      message: 'temporary outage',
    });
  });

  it('caches label ids after the first lookup and drops the cache when labelling fails', async () => {
    const client = {
      users: {
        threads: { get: jest.fn() },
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
  it('returns SENT messages with send times and skips unusable messages', async () => {
    const threadsGet = jest.fn().mockResolvedValue({
      data: {
        messages: [
          {
            id: 'a1b2c3d4e5f60001',
            internalDate: '1734048000000',
            labelIds: ['INBOX', 'SENT'],
          },
          {
            id: 'a1b2c3d4e5f60002',
            internalDate: '1734048060000',
            labelIds: ['INBOX'],
          },
          { id: 'a1b2c3d4e5f60003', labelIds: ['SENT'] },
          { internalDate: '1734048120000', labelIds: ['SENT'] },
          {
            id: 'a1b2c3d4e5f60004',
            internalDate: '1734048120000',
            labelIds: ['SENT'],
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
        sentMessageId: 'a1b2c3d4e5f60001',
        sentAtIso: '2024-12-13T00:00:00.000Z',
      },
      {
        sentMessageId: 'a1b2c3d4e5f60004',
        sentAtIso: '2024-12-13T00:02:00.000Z',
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

describe('GmailInboundApi sent-message lookup failure', () => {
  it('rejects when the thread read fails so the message stays unprocessed for retry', async () => {
    const threadsGet = jest
      .fn()
      .mockRejectedValue(new Error('thread read failed'));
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
    ).rejects.toThrow('thread read failed');
  });
});

describe('GmailInboundApi RFC Message-ID lookup', () => {
  type GmailMessagesList = jest.MockedFunction<
    (params: {
      userId: string;
      q: string;
      pageToken: string | undefined;
    }) => Promise<{
      data: { messages?: Array<{ threadId?: string }> };
    }>
  >;

  type RfcMessageLookupApi = GmailInboundApi & {
    findThreadIdByRfcMessageId: (
      rfcMessageId: string,
    ) => Promise<string | null>;
  };

  const hasRfcMessageLookup = (
    value: GmailInboundApi,
  ): value is RfcMessageLookupApi =>
    'findThreadIdByRfcMessageId' in value &&
    typeof value.findThreadIdByRfcMessageId === 'function';

  const clientWithMessagesList = (messagesList: GmailMessagesList) => ({
    users: {
      threads: { get: jest.fn() },
      history: { list: jest.fn() },
      messages: { list: messagesList, get: jest.fn(), modify: jest.fn() },
      getProfile: jest.fn(),
      labels: { list: jest.fn(), create: jest.fn() },
      watch: jest.fn(),
    },
  });

  it('searches SENT messages by RFC Message-ID and returns the first thread id', async () => {
    const messagesList: GmailMessagesList = jest.fn().mockResolvedValue({
      data: {
        messages: [
          { id: 'message-1', threadId: 'thread-original-1' },
          { id: 'message-2', threadId: 'thread-original-2' },
        ],
      },
    });
    const api = new GmailInboundApi(clientWithMessagesList(messagesList), {});

    if (!hasRfcMessageLookup(api)) throw new Error('lookup is not available');
    const rfcMessageLookupApi = api;
    await expect(
      rfcMessageLookupApi.findThreadIdByRfcMessageId('original@example.com'),
    ).resolves.toBe('thread-original-1');
    expect(messagesList.mock.calls[0]?.[0].userId).toBe('me');
    expect(messagesList.mock.calls[0]?.[0].pageToken).toBeUndefined();
    expect(messagesList.mock.calls[0]?.[0].q).toContain(
      'rfc822msgid:original@example.com',
    );
    expect(messagesList.mock.calls[0]?.[0].q).toContain('in:sent');
  });

  it('returns null when RFC Message-ID search lists no message', async () => {
    const messagesList: GmailMessagesList = jest
      .fn()
      .mockResolvedValue({ data: {} });
    const api = new GmailInboundApi(clientWithMessagesList(messagesList), {});

    if (!hasRfcMessageLookup(api)) throw new Error('lookup is not available');
    const rfcMessageLookupApi = api;
    await expect(
      rfcMessageLookupApi.findThreadIdByRfcMessageId('missing@example.com'),
    ).resolves.toBeNull();
  });

  it('propagates an RFC Message-ID search error', async () => {
    const messagesList: GmailMessagesList = jest
      .fn()
      .mockRejectedValue(new Error('Gmail search failed'));
    const api = new GmailInboundApi(clientWithMessagesList(messagesList), {});

    if (!hasRfcMessageLookup(api)) throw new Error('lookup is not available');
    const rfcMessageLookupApi = api;
    await expect(
      rfcMessageLookupApi.findThreadIdByRfcMessageId('original@example.com'),
    ).rejects.toThrow('Gmail search failed');
  });
});
