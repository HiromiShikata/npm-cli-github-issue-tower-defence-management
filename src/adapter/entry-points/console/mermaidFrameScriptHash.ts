import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import * as path from 'node:path';
import {
  MERMAID_FRAME_RECEIVER_SCRIPT,
  MERMAID_FRAME_SCRIPT_PATH,
  toInlineScriptText,
} from './mermaidFrameInlineDocument';

type CachedHash = { signature: string; source: string | null };

const cachedByDirectory = new Map<string, CachedHash>();

export const readMermaidFrameReceiverScriptHashSource = (): string => {
  const digest = createHash('sha256')
    .update(toInlineScriptText(MERMAID_FRAME_RECEIVER_SCRIPT), 'utf8')
    .digest('base64');
  return `'sha256-${digest}'`;
};

export const readMermaidFrameScriptHashSource = (
  uiDistDir: string,
): string | null => {
  const filePath = path.join(uiDistDir, MERMAID_FRAME_SCRIPT_PATH);
  let signature: string;
  try {
    const stats = statSync(filePath);
    signature = `${stats.size}:${stats.mtimeMs}`;
  } catch {
    return null;
  }
  const cached = cachedByDirectory.get(uiDistDir);
  if (cached !== undefined && cached.signature === signature) {
    return cached.source;
  }
  const digest = createHash('sha256')
    .update(toInlineScriptText(readFileSync(filePath, 'utf8')), 'utf8')
    .digest('base64');
  const source = `'sha256-${digest}'`;
  cachedByDirectory.set(uiDistDir, { signature, source });
  return source;
};
