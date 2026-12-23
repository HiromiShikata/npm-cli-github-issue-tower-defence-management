import { gmailMessageToInboundMessage } from './inboundGmailMessage';
import type { GmailMessageResource } from './inboundGmailMessage';

const htmlMessage = (html: string): GmailMessageResource => ({
  id: 'html-markup',
  threadId: 'thread-html-markup',
  internalDate: '1734048000000',
  payload: {
    mimeType: 'text/html',
    body: { data: Buffer.from(html).toString('base64url') },
  },
});

describe('gmailMessageToInboundMessage HTML body conversion', () => {
  const cases = [
    {
      name: 'removes style contents including an unterminated style block',
      html: '<style>.button { color: #525252 }</style><p>Visible text</p><style>hidden',
      expected: 'Visible text',
    },
    {
      name: 'removes script contents and HTML comment contents',
      html: '<p>Before</p><script>alert("hidden")</script><!-- hidden --><p>After</p>',
      expected: 'Before After',
    },
    {
      name: 'keeps text after complete empty comments',
      html: '<p>First</p><!--><p>Second</p><!---><p>Third</p>',
      expected: 'First Second Third',
    },
    {
      name: 'decodes decimal and hexadecimal numeric character references',
      html: '<p>&#128512; &#x1F642; &#x110000;</p>',
      expected: '😀 🙂 �',
    },
    {
      name: 'decodes numeric character references without semicolons',
      html: '<p>&#128512 &#x1F642</p>',
      expected: '😀 🙂',
    },
  ] satisfies { name: string; html: string; expected: string }[];

  it.each(cases)('$name', ({ html, expected }) => {
    expect(gmailMessageToInboundMessage(htmlMessage(html)).body).toBe(expected);
  });

  it('keeps link href values in the converted body', () => {
    expect(
      gmailMessageToInboundMessage(
        htmlMessage(
          '<p>Open <a href="https://example.com/request">the request</a></p>',
        ),
      ).body,
    ).toContain('https://example.com/request');
  });

  it('collapses HTML whitespace', () => {
    expect(
      gmailMessageToInboundMessage(
        htmlMessage('<p>First</p>\n\n <p>Second\tthird</p>'),
      ).body,
    ).toBe('First Second third');
  });

  it('prefers and leaves a text/plain part untouched', () => {
    const message: GmailMessageResource = {
      ...htmlMessage('<p>HTML body</p>'),
      payload: {
        mimeType: 'multipart/alternative',
        parts: [
          {
            mimeType: 'text/plain',
            body: { data: Buffer.from('Plain\n body').toString('base64url') },
          },
          {
            mimeType: 'text/html',
            body: {
              data: Buffer.from('<p>HTML body</p>').toString('base64url'),
            },
          },
        ],
      },
    };

    expect(gmailMessageToInboundMessage(message).body).toBe('Plain\n body');
  });

  it('keeps a real labelled transaction number available for routing', () => {
    expect(
      gmailMessageToInboundMessage(
        htmlMessage('<p>Transaction number: 98765432</p>'),
      ).body,
    ).toContain('98765432');
  });
});
