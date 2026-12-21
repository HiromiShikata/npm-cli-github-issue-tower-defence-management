import { gzipSync, deflateRawSync } from 'node:zlib';
import {
  classifyDmarcAggregateXml,
  extractDmarcReportXml,
  isDmarcAggregateReportSubject,
} from './dmarcAggregateReport';

const xmlDocument = (records: string, metadata = '<report_metadata />') =>
  `<feedback><report_metadata>${metadata}</report_metadata><policy_published /><record>${records}</record></feedback>`;

const record = (dkim: string, spf: string) =>
  `<row><policy_evaluated><dkim>${dkim}</dkim><spf>${spf}</spf></policy_evaluated></row>`;

const zipEntry = (filename: string, content: Buffer, method: 0 | 8) => {
  const compressed = method === 0 ? content : deflateRawSync(content);
  const filenameBytes = Buffer.from(filename);
  const localHeader = Buffer.alloc(30 + filenameBytes.length);
  localHeader.writeUInt32LE(0x04034b50, 0);
  localHeader.writeUInt16LE(20, 4);
  localHeader.writeUInt16LE(method, 8);
  localHeader.writeUInt32LE(content.length, 18);
  localHeader.writeUInt32LE(compressed.length, 22);
  localHeader.writeUInt16LE(filenameBytes.length, 26);
  filenameBytes.copy(localHeader, 30);
  const centralHeader = Buffer.alloc(46 + filenameBytes.length);
  centralHeader.writeUInt32LE(0x02014b50, 0);
  centralHeader.writeUInt16LE(20, 4);
  centralHeader.writeUInt16LE(20, 6);
  centralHeader.writeUInt16LE(method, 10);
  centralHeader.writeUInt32LE(content.length, 24);
  centralHeader.writeUInt32LE(compressed.length, 20);
  centralHeader.writeUInt16LE(filenameBytes.length, 28);
  centralHeader.writeUInt32LE(0, 42);
  filenameBytes.copy(centralHeader, 46);
  centralHeader.writeUInt32LE(0, 42);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(centralHeader.length, 12);
  end.writeUInt32LE(localHeader.length + compressed.length, 16);
  return Buffer.concat([localHeader, compressed, centralHeader, end]);
};

describe('isDmarcAggregateReportSubject', () => {
  it.each([
    { subject: 'Report Domain: example.com', expected: true },
    { subject: '  report domain: example.com', expected: true },
    {
      subject:
        '[Preview] Report Domain: uminoseisaku.com Submitter: enterprise.protection.outlook.com Report-ID: 123',
      expected: true,
    },
    { subject: '[preview] report domain: example.com', expected: true },
    { subject: '  [PREVIEW] Report Domain: example.com  ', expected: true },
    { subject: 'Report Domainless: example.com', expected: false },
    { subject: 'Aggregate report: example.com', expected: false },
    { subject: '[Preview]Report Domain: example.com', expected: false },
    { subject: '[Draft] Report Domain: example.com', expected: false },
    { subject: 'Re: Report Domain: example.com', expected: false },
    { subject: '[Preview] Report Domainless: example.com', expected: false },
    { subject: '[Preview] Aggregate report: example.com', expected: false },
    { subject: 'Fwd: [Preview] Report Domain: example.com', expected: false },
    {
      subject: '[Preview] [Preview] Report Domain: example.com',
      expected: false,
    },
  ])('$subject returns $expected', ({ subject, expected }) => {
    expect(isDmarcAggregateReportSubject(subject)).toBe(expected);
  });

  it('recognises an all-pass [Preview] report subject', () => {
    const subject =
      '[Preview] Report Domain: uminoseisaku.com Submitter: enterprise.protection.outlook.com Report-ID: 123';
    const xml = xmlDocument(record('pass', 'pass'));

    expect(isDmarcAggregateReportSubject(subject)).toBe(true);
    expect(classifyDmarcAggregateXml(xml)).toEqual({ kind: 'allPass' });
  });
});

describe('extractDmarcReportXml', () => {
  const xml = '<feedback><report_metadata /></feedback>';
  it.each([
    {
      name: 'plain XML',
      filename: 'report.xml',
      bytes: Buffer.from(xml),
      expected: { kind: 'ok', xml },
    },
    {
      name: 'gzipped XML',
      filename: 'report.xml.gz',
      bytes: gzipSync(Buffer.from(xml)),
      expected: { kind: 'ok', xml },
    },
    {
      name: 'stored ZIP XML',
      filename: 'report.zip',
      bytes: zipEntry('nested/report.xml', Buffer.from(xml), 0),
      expected: { kind: 'ok', xml },
    },
    {
      name: 'deflated ZIP XML',
      filename: 'report.zip',
      bytes: zipEntry('nested/report.xml', Buffer.from(xml), 8),
      expected: { kind: 'ok', xml },
    },
  ])('$name returns the XML', ({ filename, bytes, expected }) => {
    expect(extractDmarcReportXml(filename, bytes)).toEqual(expected);
  });

  it.each([
    {
      name: 'unsupported filename',
      filename: 'report.txt',
      bytes: Buffer.from(xml),
    },
    {
      name: 'corrupt gzip',
      filename: 'report.xml.gz',
      bytes: Buffer.from('not gzip'),
    },
    {
      name: 'ZIP without XML',
      filename: 'report.zip',
      bytes: zipEntry('nested/report.txt', Buffer.from(xml), 0),
    },
    {
      name: 'corrupt ZIP',
      filename: 'report.zip',
      bytes: Buffer.from('not zip'),
    },
  ])('$name returns an error', ({ filename, bytes }) => {
    const result = extractDmarcReportXml(filename, bytes);
    expect(result.kind).toBe('error');
    if (result.kind === 'error')
      expect(result.reason).toEqual(expect.any(String));
  });

  it.each([
    {
      name: 'gzip exceeding the decompressed size limit',
      filename: 'report.xml.gz',
      bytes: gzipSync(Buffer.alloc(16 * 1024 * 1024 + 1)),
    },
    {
      name: 'deflated ZIP exceeding the decompressed size limit',
      filename: 'report.zip',
      bytes: zipEntry(
        'nested/report.xml',
        Buffer.alloc(16 * 1024 * 1024 + 1),
        8,
      ),
    },
  ])('$name returns an extraction error', ({ filename, bytes }) => {
    expect(extractDmarcReportXml(filename, bytes)).toEqual({
      kind: 'error',
      reason: 'decompressedSizeLimitExceeded',
    });
  });
});

describe('classifyDmarcAggregateXml', () => {
  it.each([
    {
      name: 'all dkim passes',
      xml: xmlDocument(record('pass', 'fail')),
      expected: { kind: 'allPass' },
    },
    {
      name: 'all spf passes',
      xml: xmlDocument(record('fail', 'pass')),
      expected: { kind: 'allPass' },
    },
    {
      name: 'both protocols pass',
      xml: xmlDocument(record('pass', 'pass')),
      expected: { kind: 'allPass' },
    },
    {
      name: 'one record fails both protocols',
      xml: xmlDocument(`${record('pass', 'fail')}${record('fail', 'fail')}`),
      expected: { kind: 'notAllPass' },
    },
    {
      name: 'zero records',
      xml: '<feedback><report_metadata /><policy_published /></feedback>',
      expected: 'unparseable',
    },
    {
      name: 'record lacks policy evaluated values',
      xml: xmlDocument('<row><policy_evaluated /></row>'),
      expected: 'unparseable',
    },
    {
      name: 'feedback lacks report metadata',
      xml: '<feedback><record><row><policy_evaluated><dkim>pass</dkim><spf>pass</spf></policy_evaluated></row></record></feedback>',
      expected: 'unparseable',
    },
    {
      name: 'document is not feedback',
      xml: '<report><report_metadata /><record /></report>',
      expected: 'unparseable',
    },
    {
      name: 'namespace-prefixed tags',
      xml: `<d:feedback xmlns:d="urn:example"><d:report_metadata /><d:record><d:row><d:policy_evaluated><d:dkim>pass</d:dkim><d:spf>fail</d:spf></d:policy_evaluated></d:row></d:record></d:feedback>`,
      expected: { kind: 'allPass' },
    },
  ])('$name classifies the report', ({ xml, expected }) => {
    const result = classifyDmarcAggregateXml(xml);
    if (expected === 'unparseable') {
      expect(result.kind).toBe('unparseable');
      return;
    }
    expect(result).toEqual(expected);
  });

  it.each([
    { name: 'XML declaration', prefix: '<?xml version="1.0"?>' },
    { name: 'leading whitespace and comment', prefix: ' \n<!-- comment -->\n' },
  ])('$name is accepted before the feedback root', ({ prefix }) => {
    expect(
      classifyDmarcAggregateXml(
        `${prefix}${xmlDocument(record('pass', 'fail'))}`,
      ),
    ).toEqual({ kind: 'allPass' });
    expect(
      classifyDmarcAggregateXml(
        `${prefix}${xmlDocument(record('fail', 'fail'))}`,
      ),
    ).toEqual({ kind: 'notAllPass' });
  });

  it.each([
    {
      name: 'many comments before the feedback root',
      prefix: `<!--${'--><!--'.repeat(30)}-->`,
      expected: { kind: 'allPass' },
    },
    {
      name: 'many processing instructions before the feedback root',
      prefix: `<?x${'?><?x'.repeat(30)}?>`,
      expected: { kind: 'allPass' },
    },
    {
      name: 'an unclosed comment before the feedback root',
      prefix: `<!--${'--><!--'.repeat(30)}`,
      expected: 'unparseable',
    },
    {
      name: 'an unclosed processing instruction before the feedback root',
      prefix: `<?x${'?><?x'.repeat(30)}`,
      expected: 'unparseable',
    },
  ])(
    '$name remains bounded while scanning the prolog',
    ({ prefix, expected }) => {
      const startedAt = performance.now();
      const result = classifyDmarcAggregateXml(
        `${prefix}${xmlDocument(record('pass', 'fail'))}`,
      );
      expect(performance.now() - startedAt).toBeLessThan(1000);
      if (expected === 'unparseable') {
        expect(result.kind).toBe(expected);
        return;
      }
      expect(result).toEqual(expected);
    },
  );

  it.each([
    {
      name: 'a record without policy evaluated values',
      xml: '<feedback><report_metadata /><record><row /></record><record><row><policy_evaluated><dkim>pass</dkim><spf>pass</spf></policy_evaluated></row></record></feedback>',
      expected: 'unparseable',
    },
    {
      name: 'two records that both pass',
      xml: '<feedback><report_metadata /><record><row><policy_evaluated><dkim>pass</dkim><spf>fail</spf></policy_evaluated></row></record><record><row><policy_evaluated><dkim>fail</dkim><spf>pass</spf></policy_evaluated></row></record></feedback>',
      expected: { kind: 'allPass' },
    },
    {
      name: 'one record failing both protocols',
      xml: '<feedback><report_metadata /><record><row><policy_evaluated><dkim>fail</dkim><spf>fail</spf></policy_evaluated></row></record></feedback>',
      expected: { kind: 'notAllPass' },
    },
  ])('$name is classified per record', ({ xml, expected }) => {
    const result = classifyDmarcAggregateXml(xml);
    if (expected === 'unparseable') expect(result.kind).toBe(expected);
    else expect(result).toEqual(expected);
  });
});

describe('classifyDmarcAggregateXml on unclosed or truncated XML', () => {
  const passingRecordClosed = record('pass', 'fail');
  const failingRecordClosed = record('fail', 'fail');
  const failingRecordUnclosed =
    '<record><row><policy_evaluated><dkim>fail</dkim><spf>fail</spf></policy_evaluated></row>';
  const feedbackOpen = '<feedback><report_metadata /><policy_published />';

  it.each([
    {
      name: 'second failing record has no closing record or feedback tag',
      xml: `${feedbackOpen}<record>${passingRecordClosed}</record>${failingRecordUnclosed}`,
      expected: 'unparseable',
    },
    {
      name: 'second record is truncated inside its row',
      xml: `${feedbackOpen}<record>${passingRecordClosed}</record><record><row><source_ip>`,
      expected: 'unparseable',
    },
    {
      name: 'root feedback element has no closing tag',
      xml: `${feedbackOpen}<record>${passingRecordClosed}</record>`,
      expected: 'unparseable',
    },
    {
      name: 'complete report with a failing record closed',
      xml: xmlDocument(`${passingRecordClosed}${failingRecordClosed}`),
      expected: 'notAllPass',
    },
    {
      name: 'complete report with every record passing and closed',
      xml: xmlDocument(`${passingRecordClosed}${record('pass', 'pass')}`),
      expected: 'allPass',
    },
  ])('$name is classified as $expected', ({ xml, expected }) => {
    expect(classifyDmarcAggregateXml(xml).kind).toBe(expected);
  });
});

describe('classifyDmarcAggregateXml on hostile unclosed input', () => {
  it.each([
    { name: 'many unclosed record openings', repetitions: 200000 },
    { name: 'a smaller run of unclosed record openings', repetitions: 50000 },
  ])(
    '$name is classified unparseable within 2000 ms',
    ({ repetitions }) => {
      const xml = `<feedback><report_metadata /><policy_published />${'<record>'.repeat(repetitions)}`;
      const startedAt = performance.now();
      const result = classifyDmarcAggregateXml(xml);
      const elapsedMs = performance.now() - startedAt;
      expect(elapsedMs).toBeLessThan(2000);
      expect(result.kind).toBe('unparseable');
    },
    30000,
  );
});
