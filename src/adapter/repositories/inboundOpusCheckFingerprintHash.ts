import { createHash } from 'node:crypto';

export const inboundOpusCheckFingerprintOf = (source: string): string =>
  createHash('sha256').update(source, 'utf8').digest('hex');
