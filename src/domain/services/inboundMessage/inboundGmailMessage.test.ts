import { gmailMessageToInboundMessage } from './inboundGmailMessage';
import type { GmailMessageResource } from './inboundGmailMessage';

describe('gmailMessageToInboundMessage', () => {
  const cases = [
    {
      name: 'decodes plain text and parses sender address',
      message: {
        id: 'm1',
        threadId: 't1',
        internalDate: '1734048000000',
        labelIds: ['INBOX'],
        payload: {
          headers: [
            { name: 'From', value: 'Sender Name <sender@example.com>' },
            { name: 'Subject', value: 'Hello' },
          ],
          mimeType: 'text/plain',
          body: { data: Buffer.from('plain body').toString('base64url') },
        },
      },
      expected: {
        messageId: 'm1',
        channel: 'gmail',
        conversationId: 't1',
        senderAddress: 'sender@example.com',
        senderDisplayName: 'Sender Name',
        sentAtIso: '2024-12-13T00:00:00.000Z',
        subject: 'Hello',
        body: 'plain body',
        labelIds: ['INBOX'],
        isSentByMailbox: false,
      },
    },
    {
      name: 'falls back to stripped html and marks sent mail',
      message: {
        id: 'm2',
        threadId: 't2',
        internalDate: '1734048000000',
        labelIds: ['SENT'],
        payload: {
          headers: [{ name: 'From', value: 'sender@example.com' }],
          mimeType: 'text/html',
          body: {
            data: Buffer.from('<p>html <b>body</b></p>').toString('base64url'),
          },
        },
      },
      expected: {
        messageId: 'm2',
        channel: 'gmail',
        conversationId: 't2',
        senderAddress: 'sender@example.com',
        senderDisplayName: null,
        sentAtIso: '2024-12-13T00:00:00.000Z',
        subject: '',
        body: 'html body',
        labelIds: ['SENT'],
        isSentByMailbox: true,
      },
    },
  ] satisfies {
    name: string;
    message: GmailMessageResource;
    expected: object;
  }[];
  it.each(cases)('$name', ({ message, expected }) => {
    expect(gmailMessageToInboundMessage(message)).toEqual(expected);
  });

  it('removes quoted display-name syntax while preserving the address', () => {
    const result = gmailMessageToInboundMessage({
      id: 'm3',
      threadId: 't3',
      internalDate: '1734048000000',
      payload: {
        headers: [{ name: 'From', value: '"山田 太郎" <a@example.com>' }],
      },
    });
    expect(result.senderAddress).toBe('a@example.com');
    expect(result.senderDisplayName).toBe('山田 太郎');
  });

  it('unescapes quotes in a quoted sender display name', () => {
    const result = gmailMessageToInboundMessage({
      id: 'm4',
      threadId: 't4',
      internalDate: '1734048000000',
      payload: {
        headers: [{ name: 'From', value: '"Foo \\"Bar\\"" <a@b.co>' }],
      },
    });
    expect(result.senderDisplayName).toBe('Foo "Bar"');
  });

  it('unescapes backslashes in a quoted sender display name', () => {
    const result = gmailMessageToInboundMessage({
      id: 'm5',
      threadId: 't5',
      internalDate: '1734048000000',
      payload: {
        headers: [{ name: 'From', value: '"Back\\\\slash" <a@b.co>' }],
      },
    });
    expect(result.senderDisplayName).toBe('Back\\slash');
  });
});
