import { gunzipSync, inflateRawSync } from 'node:zlib';

const DMARC_DECOMPRESSION_MAX_OUTPUT_BYTES = 16 * 1024 * 1024;

export const isDmarcAggregateReportSubject = (subject: string): boolean =>
  /^report domain:/i.test(subject.trim());

export const extractDmarcReportXml = (
  filename: string,
  bytes: Buffer,
): { kind: 'ok'; xml: string } | { kind: 'error'; reason: string } => {
  try {
    if (filename.endsWith('.xml'))
      return { kind: 'ok', xml: bytes.toString('utf8') };
    if (filename.endsWith('.xml.gz'))
      return {
        kind: 'ok',
        xml: gunzipSync(bytes, {
          maxOutputLength: DMARC_DECOMPRESSION_MAX_OUTPUT_BYTES,
        }).toString('utf8'),
      };
    if (!filename.endsWith('.zip'))
      return { kind: 'error', reason: 'unsupportedFilename' };
    const end = bytes.lastIndexOf(Buffer.from('PK\x05\x06'));
    if (end < 0 || end + 22 > bytes.length)
      return { kind: 'error', reason: 'corruptZip' };
    const size = bytes.readUInt32LE(end + 12);
    const directory = bytes.readUInt32LE(end + 16);
    if (directory + size > bytes.length)
      return { kind: 'error', reason: 'corruptZip' };
    let offset = directory;
    while (offset < directory + size) {
      if (bytes.readUInt32LE(offset) !== 0x02014b50)
        return { kind: 'error', reason: 'corruptZip' };
      const method = bytes.readUInt16LE(offset + 10);
      const compressedSize = bytes.readUInt32LE(offset + 20);
      const filenameSize = bytes.readUInt16LE(offset + 28);
      const extraSize = bytes.readUInt16LE(offset + 30);
      const commentSize = bytes.readUInt16LE(offset + 32);
      const name = bytes
        .subarray(offset + 46, offset + 46 + filenameSize)
        .toString();
      const localOffset = bytes.readUInt32LE(offset + 42);
      offset += 46 + filenameSize + extraSize + commentSize;
      if (!name.endsWith('.xml')) continue;
      if (
        localOffset + 30 > bytes.length ||
        bytes.readUInt32LE(localOffset) !== 0x04034b50
      )
        return { kind: 'error', reason: 'corruptZip' };
      const localFilenameSize = bytes.readUInt16LE(localOffset + 26);
      const localExtraSize = bytes.readUInt16LE(localOffset + 28);
      const start = localOffset + 30 + localFilenameSize + localExtraSize;
      const compressed = bytes.subarray(start, start + compressedSize);
      if (compressed.length !== compressedSize)
        return { kind: 'error', reason: 'corruptZip' };
      if (method !== 0 && method !== 8)
        return { kind: 'error', reason: 'unsupportedCompression' };
      const content =
        method === 0
          ? compressed
          : inflateRawSync(compressed, {
              maxOutputLength: DMARC_DECOMPRESSION_MAX_OUTPUT_BYTES,
            });
      return { kind: 'ok', xml: content.toString('utf8') };
    }
    return { kind: 'error', reason: 'xmlEntryMissing' };
  } catch (error) {
    if (
      typeof error === 'object' &&
      error !== null &&
      'code' in error &&
      error.code === 'ERR_BUFFER_TOO_LARGE'
    )
      return { kind: 'error', reason: 'decompressedSizeLimitExceeded' };
    return {
      kind: 'error',
      reason: filename.endsWith('.zip') ? 'corruptZip' : 'unreadableAttachment',
    };
  }
};

const isXmlNameCharacter = (character: string): boolean => {
  const code = character.charCodeAt(0);
  return (
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122) ||
    (code >= 48 && code <= 57) ||
    character === '_' ||
    character === '.' ||
    character === ':' ||
    character === '-'
  );
};

const hasFeedbackRoot = (xml: string): boolean => {
  let cursor = 0;
  while (cursor < xml.length) {
    while (cursor < xml.length && /\s/.test(xml[cursor])) cursor++;
    if (xml.startsWith('<?', cursor)) {
      const end = xml.indexOf('?>', cursor + 2);
      if (end < 0) return false;
      cursor = end + 2;
      continue;
    }
    if (xml.startsWith('<!--', cursor)) {
      const end = xml.indexOf('-->', cursor + 4);
      if (end < 0) return false;
      cursor = end + 3;
      continue;
    }
    break;
  }
  if (xml[cursor] !== '<') return false;
  let nameEnd = cursor + 1;
  while (nameEnd < xml.length && isXmlNameCharacter(xml[nameEnd])) nameEnd++;
  const name = xml.slice(cursor + 1, nameEnd);
  const separator = name.lastIndexOf(':');
  if (
    (separator < 0 && name !== 'feedback') ||
    (separator >= 0 &&
      (separator === 0 ||
        separator !== name.indexOf(':') ||
        separator === name.length - 1 ||
        name.slice(separator + 1).toLowerCase() !== 'feedback'))
  )
    return false;
  return xml.indexOf('>', nameEnd) >= 0;
};

const tag = (name: string): string => `(?:[A-Za-z_][\\w.-]*:)?${name}`;
const element = (xml: string, name: string): string[] =>
  [
    ...xml.matchAll(
      new RegExp(`<${tag(name)}\\b[^>]*>([\\s\\S]*?)</${tag(name)}\\s*>`, 'gi'),
    ),
  ].map((match) => match[1]);
const hasElement = (xml: string, name: string): boolean =>
  new RegExp(
    `<${tag(name)}\\b[^>]*(?:/>|>[\\s\\S]*?</${tag(name)}\\s*>)`,
    'i',
  ).test(xml);

export const classifyDmarcAggregateXml = (
  xml: string,
):
  | { kind: 'allPass' }
  | { kind: 'notAllPass' }
  | { kind: 'unparseable'; reason: string } => {
  if (!hasFeedbackRoot(xml) || !hasElement(xml, 'report_metadata'))
    return { kind: 'unparseable', reason: 'invalidFeedbackDocument' };
  const records = element(xml, 'record');
  if (records.length === 0)
    return { kind: 'unparseable', reason: 'recordMissing' };
  for (const [recordIndex, record] of records.entries()) {
    const policies = element(record, 'policy_evaluated');
    if (policies.length === 0)
      return {
        kind: 'unparseable',
        reason: `record${recordIndex + 1}PolicyEvaluatedMissing`,
      };
    for (const policy of policies) {
      const dkim = element(policy, 'dkim');
      const spf = element(policy, 'spf');
      if (dkim.length !== 1 || spf.length !== 1)
        return {
          kind: 'unparseable',
          reason: `record${recordIndex + 1}PolicyValueMissing`,
        };
      if (dkim[0].trim() !== 'pass' && spf[0].trim() !== 'pass')
        return { kind: 'notAllPass' };
    }
  }
  return { kind: 'allPass' };
};
