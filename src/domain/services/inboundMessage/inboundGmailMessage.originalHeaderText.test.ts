import {
  gmailMessageToInboundMessage,
  type GmailMessageResource,
} from './inboundGmailMessage';

const multipartMessage = (
  parts: NonNullable<NonNullable<GmailMessageResource['payload']>['parts']>,
): GmailMessageResource => ({
  id: 'message-original-header',
  threadId: 'thread-original-header',
  internalDate: '1734048000000',
  labelIds: ['INBOX'],
  payload: {
    headers: [{ name: 'From', value: 'sender@example.com' }],
    mimeType: 'multipart/mixed',
    parts,
  },
});

describe('gmailMessageToInboundMessage original header text', () => {
  it('decodes the text/rfc822-headers MIME part', () => {
    const result = gmailMessageToInboundMessage(
      multipartMessage([
        {
          mimeType: 'text/plain',
          body: { data: Buffer.from('Delivery failed').toString('base64url') },
        },
        {
          mimeType: 'text/rfc822-headers',
          body: {
            data: Buffer.from(
              'Message-ID: <original@example.com>\r\nSubject: Original',
            ).toString('base64url'),
          },
        },
      ]),
    );

    expect(result.originalHeaderText).toContain(
      'Message-ID: <original@example.com>',
    );
  });

  it('does not add original header text when the MIME part is absent', () => {
    const result = gmailMessageToInboundMessage(
      multipartMessage([
        {
          mimeType: 'text/plain',
          body: { data: Buffer.from('Delivery failed').toString('base64url') },
        },
      ]),
    );

    expect(
      Object.prototype.hasOwnProperty.call(result, 'originalHeaderText'),
    ).toBe(false);
  });
});
