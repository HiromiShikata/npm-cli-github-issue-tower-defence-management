import {
  type GmailMessageResource,
  gmailMessageToInboundMessageWithThreadHeaders,
} from './inboundGmailMessage';

const gmailMessageWith = (
  headers: { name: string; value: string }[],
): GmailMessageResource => ({
  id: 'synthetic-message-930001',
  threadId: 'synthetic-thread-930001',
  internalDate: '1797954015000',
  labelIds: [],
  payload: {
    headers: [{ name: 'From', value: 'sender@example.test' }, ...headers],
    mimeType: 'text/plain',
    body: { data: Buffer.from('Synthetic body').toString('base64url') },
  },
});

describe('gmailMessageToInboundMessageWithThreadHeaders', () => {
  it.each([
    {
      name: 'an In-Reply-To header',
      headers: [{ name: 'In-Reply-To', value: '<synthetic-1@example.test>' }],
      expected: 'replyHeader',
    },
    {
      name: 'a References header',
      headers: [{ name: 'References', value: '<synthetic-1@example.test>' }],
      expected: 'replyHeader',
    },
    {
      name: 'a lower-case in-reply-to header name',
      headers: [{ name: 'in-reply-to', value: '<synthetic-1@example.test>' }],
      expected: 'replyHeader',
    },
    {
      name: 'neither In-Reply-To nor References',
      headers: [{ name: 'Feedback-ID', value: 'synthetic:service' }],
      expected: 'noReplyHeader',
    },
  ])('sets threadHeaders from $name', ({ headers, expected }) => {
    expect(
      gmailMessageToInboundMessageWithThreadHeaders(gmailMessageWith(headers))
        .threadHeaders,
    ).toBe(expected);
  });
});
