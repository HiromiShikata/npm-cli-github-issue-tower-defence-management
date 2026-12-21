import { gunzipSync, inflateRawSync } from 'node:zlib';

const DMARC_DECOMPRESSION_MAX_OUTPUT_BYTES = 16 * 1024 * 1024;

export const isDmarcAggregateReportSubject = (subject: string): boolean =>
  /^(?:\[preview\] )?report domain:/i.test(subject.trim());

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

type XmlTag = {
  name: string;
  localName: string;
  isClosing: boolean;
  isSelfClosing: boolean;
  tagStart: number;
  contentStart: number;
};

type XmlMarkup =
  | { kind: 'end' }
  | { kind: 'malformed' }
  | { kind: 'skipped'; next: number }
  | { kind: 'tag'; tag: XmlTag };

type OpenElement = {
  name: string;
  contentStart: number;
  hasChildElement: boolean;
};

type OpenRecord = { policyCount: number };

type OpenPolicy = {
  dkimCount: number;
  dkimPasses: boolean;
  spfCount: number;
  spfPasses: boolean;
};

type DmarcScan = {
  elements: OpenElement[];
  records: OpenRecord[];
  policies: OpenPolicy[];
  rootClosed: boolean;
  reportMetadataSeen: boolean;
  recordCount: number;
  hasFailingPolicy: boolean;
};

type DmarcClassification =
  | { kind: 'allPass' }
  | { kind: 'notAllPass' }
  | { kind: 'unparseable'; reason: string };

const unparseable = (reason: string): DmarcClassification => ({
  kind: 'unparseable',
  reason,
});

const XML_NAME_PATTERN = /[A-Za-z0-9_.:-]*/y;

const skipPast = (xml: string, from: number, terminator: string): XmlMarkup => {
  const end = xml.indexOf(terminator, from);
  return end < 0
    ? { kind: 'malformed' }
    : { kind: 'skipped', next: end + terminator.length };
};

const readXmlMarkup = (xml: string, cursor: number): XmlMarkup => {
  const tagStart = xml.indexOf('<', cursor);
  if (tagStart < 0) return { kind: 'end' };
  if (xml.startsWith('<!--', tagStart))
    return skipPast(xml, tagStart + 4, '-->');
  if (xml.startsWith('<![CDATA[', tagStart))
    return skipPast(xml, tagStart + 9, ']]>');
  if (xml.startsWith('<?', tagStart)) return skipPast(xml, tagStart + 2, '?>');
  if (xml.startsWith('<!', tagStart)) return skipPast(xml, tagStart + 2, '>');
  const tagEnd = xml.indexOf('>', tagStart + 1);
  if (tagEnd < 0) return { kind: 'malformed' };
  const isClosing = xml[tagStart + 1] === '/';
  const nameStart = tagStart + (isClosing ? 2 : 1);
  XML_NAME_PATTERN.lastIndex = nameStart;
  const rawName = XML_NAME_PATTERN.exec(xml)?.[0] ?? '';
  if (rawName.length === 0) return { kind: 'malformed' };
  const name = rawName.toLowerCase();
  return {
    kind: 'tag',
    tag: {
      name,
      localName: name.slice(name.lastIndexOf(':') + 1),
      isClosing,
      isSelfClosing: !isClosing && xml[tagEnd - 1] === '/',
      tagStart,
      contentStart: tagEnd + 1,
    },
  };
};

const openElement = (scan: DmarcScan, tag: XmlTag): string | undefined => {
  const parent = scan.elements[scan.elements.length - 1];
  if (parent === undefined && scan.rootClosed) return 'invalidFeedbackDocument';
  if (parent !== undefined) parent.hasChildElement = true;
  if (tag.localName === 'report_metadata') scan.reportMetadataSeen = true;
  if (tag.localName === 'record') {
    scan.recordCount++;
    scan.records.push({ policyCount: 0 });
  }
  if (tag.localName === 'policy_evaluated')
    scan.policies.push({
      dkimCount: 0,
      dkimPasses: false,
      spfCount: 0,
      spfPasses: false,
    });
  scan.elements.push({
    name: tag.name,
    contentStart: tag.contentStart,
    hasChildElement: false,
  });
  return undefined;
};

const closeRecord = (scan: DmarcScan): string | undefined => {
  const record = scan.records.pop();
  if (record === undefined || record.policyCount === 0)
    return 'recordPolicyEvaluatedMissing';
  return undefined;
};

const closePolicy = (scan: DmarcScan): string | undefined => {
  const policy = scan.policies.pop();
  if (policy === undefined || policy.dkimCount !== 1 || policy.spfCount !== 1)
    return 'policyValueMissing';
  if (!policy.dkimPasses && !policy.spfPasses) scan.hasFailingPolicy = true;
  const record = scan.records[scan.records.length - 1];
  if (record !== undefined) record.policyCount++;
  return undefined;
};

const closeProtocolValue = (
  scan: DmarcScan,
  element: OpenElement,
  xml: string,
  protocol: 'dkim' | 'spf',
  closeStart: number,
): string | undefined => {
  const policy = scan.policies[scan.policies.length - 1];
  if (policy === undefined) return undefined;
  if (element.hasChildElement) return 'policyValueMissing';
  const passes = xml.slice(element.contentStart, closeStart).trim() === 'pass';
  if (protocol === 'dkim') {
    policy.dkimCount++;
    policy.dkimPasses = passes;
  } else {
    policy.spfCount++;
    policy.spfPasses = passes;
  }
  return undefined;
};

const closeElement = (
  scan: DmarcScan,
  xml: string,
  tag: XmlTag,
  closeStart: number,
): string | undefined => {
  const element = scan.elements.pop();
  if (element === undefined || element.name !== tag.name)
    return 'mismatchedElement';
  if (scan.elements.length === 0) scan.rootClosed = true;
  if (tag.localName === 'record') return closeRecord(scan);
  if (tag.localName === 'policy_evaluated') return closePolicy(scan);
  if (tag.localName === 'dkim' || tag.localName === 'spf')
    return closeProtocolValue(scan, element, xml, tag.localName, closeStart);
  return undefined;
};

const applyTag = (
  scan: DmarcScan,
  xml: string,
  tag: XmlTag,
): string | undefined => {
  if (tag.isClosing) return closeElement(scan, xml, tag, tag.tagStart);
  const failure = openElement(scan, tag);
  if (failure !== undefined || !tag.isSelfClosing) return failure;
  return closeElement(scan, xml, tag, tag.contentStart);
};

const finishScan = (scan: DmarcScan): DmarcClassification => {
  if (scan.elements.length > 0) return unparseable('unclosedElement');
  if (!scan.rootClosed || !scan.reportMetadataSeen)
    return unparseable('invalidFeedbackDocument');
  if (scan.recordCount === 0) return unparseable('recordMissing');
  return { kind: scan.hasFailingPolicy ? 'notAllPass' : 'allPass' };
};

export const classifyDmarcAggregateXml = (xml: string): DmarcClassification => {
  if (!hasFeedbackRoot(xml)) return unparseable('invalidFeedbackDocument');
  const scan: DmarcScan = {
    elements: [],
    records: [],
    policies: [],
    rootClosed: false,
    reportMetadataSeen: false,
    recordCount: 0,
    hasFailingPolicy: false,
  };
  let cursor = 0;
  while (cursor < xml.length) {
    const markup = readXmlMarkup(xml, cursor);
    if (markup.kind === 'end') break;
    if (markup.kind === 'malformed') return unparseable('malformedMarkup');
    if (markup.kind === 'skipped') {
      cursor = markup.next;
      continue;
    }
    const failure = applyTag(scan, xml, markup.tag);
    if (failure !== undefined) return unparseable(failure);
    cursor = markup.tag.contentStart;
  }
  return finishScan(scan);
};
