import {
  gmailMessageToInboundMessage,
  type GmailMessageResource,
} from './inboundGmailMessage';

const encode = (text: string): string =>
  Buffer.from(text, 'utf8').toString('base64url');

const gmailMessage = (subject: string, text: string): GmailMessageResource => ({
  id: 'forwarded-sms-message-1',
  threadId: 'forwarded-sms-thread-1',
  internalDate: '1798710768000',
  labelIds: ['INBOX'],
  payload: {
    headers: [
      { name: 'From', value: 'Owner <owner-placeholder@gmail.com>' },
      { name: 'Subject', value: subject },
    ],
    mimeType: 'text/plain',
    body: { data: encode(text) },
  },
});

describe('gmailMessageToInboundMessage for forwarded SMS', () => {
  it('uses the SMS origin as the sender of a forwarded SMS', () => {
    const result = gmailMessageToInboundMessage(
      gmailMessage(
        'SMS from 191',
        'From: 191\n\nCarrier notice: the allowance is used up.',
      ),
    );

    expect(result.senderAddress).toBe('191');
    expect(result.subject).toBe('SMS from 191');
  });

  it('keeps the mail sender for an ordinary message', () => {
    const result = gmailMessageToInboundMessage(
      gmailMessage('Reply', 'From: 191\n\nnot an SMS subject'),
    );

    expect(result.senderAddress).toBe('owner-placeholder@gmail.com');
  });
});
