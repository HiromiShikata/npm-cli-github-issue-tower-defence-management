import { gmailMessageToInboundMessage } from './inboundGmailMessage';
import { inboundMessageSkipReason } from './inboundMessageSkip';
import { inboundThreadAnswerOf } from './inboundThreadAnswer';

describe('forged group headers', () => {
  it.each([
    {
      name: 'keeps a group-relayed message with the mailbox as original sender incoming',
      message: {
        id: 'forged-group',
        threadId: 'thread-forged-group',
        internalDate: '1734048000000',
        labelIds: ['INBOX'],
        payload: {
          headers: [
            { name: 'From', value: 'Sample Group <group@example.com>' },
            { name: 'X-Google-Group-Id', value: '123456789' },
            { name: 'X-Original-Sender', value: 'mailbox@example.com' },
          ],
        },
      },
    },
  ])('$name', ({ message }) => {
    const inboundMessage = gmailMessageToInboundMessage(
      message,
      'mailbox@example.com',
    );

    expect(inboundMessage.isSentByMailbox).toBe(false);
    expect(inboundThreadAnswerOf(inboundMessage, [])).toBeNull();
    expect(inboundMessageSkipReason(inboundMessage, [])).not.toBe(
      'sentByMailbox',
    );
  });
});
