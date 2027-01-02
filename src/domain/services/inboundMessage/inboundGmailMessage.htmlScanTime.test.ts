import { gmailMessageToInboundMessage } from './inboundGmailMessage';
import type { GmailMessageResource } from './inboundGmailMessage';

const htmlMessage = (html: string): GmailMessageResource => ({
  id: 'html-scan-time',
  threadId: 'thread-html-scan-time',
  internalDate: '1734048000000',
  payload: {
    mimeType: 'text/html',
    body: { data: Buffer.from(html).toString('base64url') },
  },
});

const elapsedMilliseconds = (html: string): number => {
  const start = process.hrtime.bigint();
  gmailMessageToInboundMessage(htmlMessage(html));
  return Number(process.hrtime.bigint() - start) / 1e6;
};

const fastestElapsedMilliseconds = (html: string, runs: number): number =>
  Math.min(...Array.from({ length: runs }, () => elapsedMilliseconds(html)));

const SAMPLE_RUNS = 10;

describe('gmailMessageToInboundMessage time for unclosed blocks', () => {
  const cases = [
    { name: 'style', openingTagUnit: '<style ' },
    { name: 'script', openingTagUnit: '<script ' },
  ] as const;

  it.each(cases)(
    'scans $name opening tags without a closing tag in time linear to the input length',
    ({ openingTagUnit }) => {
      const shortLength = 8000;
      const shortHtml = openingTagUnit.repeat(
        shortLength / openingTagUnit.length,
      );
      const longHtml = openingTagUnit.repeat(
        (2 * shortLength) / openingTagUnit.length,
      );
      elapsedMilliseconds(shortHtml);

      const ratio =
        fastestElapsedMilliseconds(longHtml, SAMPLE_RUNS) /
        fastestElapsedMilliseconds(shortHtml, SAMPLE_RUNS);

      expect(ratio).toBeLessThan(3);
    },
    600000,
  );
});

describe('gmailMessageToInboundMessage style and script block removal edge cases', () => {
  const cases = [
    {
      name: 'removes a style block whose closing tag has whitespace before the angle bracket',
      html: '<style media="screen">.a{}</style >Visible',
      expected: 'Visible',
    },
    {
      name: 'removes upper-case style and script blocks',
      html: '<STYLE>.a{}</STYLE><SCRIPT>x()</SCRIPT>Visible',
      expected: 'Visible',
    },
    {
      name: 'keeps text of tags that only start with the style name',
      html: '<styles>Kept</styles>',
      expected: 'Kept',
    },
    {
      name: 'removes script contents up to the first closing script tag',
      html: '<script>a()</script >Visible<script>b()',
      expected: 'Visible',
    },
  ] satisfies { name: string; html: string; expected: string }[];

  it.each(cases)('$name', ({ html, expected }) => {
    expect(gmailMessageToInboundMessage(htmlMessage(html)).body).toBe(expected);
  });
});
