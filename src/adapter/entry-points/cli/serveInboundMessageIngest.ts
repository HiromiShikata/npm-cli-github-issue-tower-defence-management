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
  const doc = YAML.parse(
    fs.readFileSync(options.configFilePath, 'utf8'),
  ) as Record<string, unknown>;
  if (
    !doc.inboundMessageIngest ||
    typeof doc.inboundMessageIngest !== 'object' ||
    !(doc.inboundMessageIngest as Record<string, unknown>).serve
  )
    throw new Error('config file must have inboundMessageIngest.serve section');
  parseInboundIngestConfig(doc.inboundMessageIngest);
  parseInboundServeConfig(
    (doc.inboundMessageIngest as Record<string, unknown>).serve,
  );
  await new Promise<void>(() => undefined);
};
