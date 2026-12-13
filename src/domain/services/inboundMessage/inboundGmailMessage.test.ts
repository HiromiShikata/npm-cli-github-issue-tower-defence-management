import { gmailMessageToInboundMessage } from './inboundGmailMessage';
import type { GmailMessageResource } from './inboundGmailMessage';

// Format references: https://developers.google.com/workspace/gmail/api/guides/push
// Format references: https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.messages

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
});
