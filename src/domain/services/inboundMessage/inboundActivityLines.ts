import type { InboundActivityRecord } from '../../entities/inboundMessage/InboundActivity';

export type InboundActivityParseResult = {
  records: InboundActivityRecord[];
  problems: string[];
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export const parseInboundActivityLines = (
  stdout: string,
): InboundActivityParseResult => {
  const records: InboundActivityRecord[] = [];
  const problems: string[] = [];
  stdout.split('\n').forEach((line, index) => {
    if (line.trim() === '') return;
    let value: unknown;
    try {
      value = JSON.parse(line);
    } catch {
      problems.push(`line ${index + 1} is invalid`);
      return;
    }
    if (
      !isRecord(value) ||
      typeof value.at !== 'string' ||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/.test(value.at) ||
      !Number.isFinite(Date.parse(value.at)) ||
      typeof value.issueUrl !== 'string' ||
      !/^https:\/\/github\.com\/[^/]+\/[^/]+\/issues\/[0-9]+$/.test(
        value.issueUrl,
      ) ||
      typeof value.host !== 'string' ||
      value.host.length === 0
    ) {
      problems.push(`line ${index + 1} is invalid`);
      return;
    }
    records.push({ at: value.at, issueUrl: value.issueUrl, host: value.host });
  });
  return { records, problems };
};
