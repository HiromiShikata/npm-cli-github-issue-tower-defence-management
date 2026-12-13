import fs from 'fs';
import YAML from 'yaml';
import type { LocalCommandRunner } from '../../../domain/usecases/adapter-interfaces/LocalCommandRunner';
import { parseInboundIngestConfig } from '../../../domain/services/inboundMessage/inboundIngestConfigParse';
import { parseInboundServeConfig } from '../../../domain/services/inboundMessage/inboundServeConfigParse';
export type ServeInboundMessageIngestOptions = {
  configFilePath: string;
  projectCode: string;
  dryRun: boolean;
};
export const serveInboundMessageIngest = async (
  options: ServeInboundMessageIngestOptions,
  _runner: LocalCommandRunner,
): Promise<void> => {
  const doc: unknown = YAML.parse(
    fs.readFileSync(options.configFilePath, 'utf8'),
  );
  if (
    !record(doc) ||
    !record(doc.inboundMessageIngest) ||
    !record(doc.inboundMessageIngest.serve)
  )
    throw new Error('config file must have inboundMessageIngest.serve section');
  parseInboundIngestConfig(doc.inboundMessageIngest);
  parseInboundServeConfig(doc.inboundMessageIngest.serve);
  await new Promise<void>(() => undefined);
};
const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
