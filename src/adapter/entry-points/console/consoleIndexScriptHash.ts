import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import * as path from 'node:path';

const CONSOLE_INDEX_FILE = 'index.html';
const INLINE_SCRIPT = /<script>([\s\S]*?)<\/script\s*>/gi;

type CachedHashSources = { signature: string; sources: string[] };

const cachedByDirectory = new Map<string, CachedHashSources>();

export const readConsoleIndexScriptHashSources = (
  uiDistDir: string,
): string[] => {
  const filePath = path.join(uiDistDir, CONSOLE_INDEX_FILE);
  const stats = statSync(filePath, { throwIfNoEntry: false });
  if (stats === undefined) return [];
  const signature = `${stats.size}:${stats.mtimeMs}`;
  const cached = cachedByDirectory.get(uiDistDir);
  if (cached !== undefined && cached.signature === signature) {
    return cached.sources;
  }
  const sources = Array.from(
    readFileSync(filePath, 'utf8').matchAll(INLINE_SCRIPT),
    ([, script]) =>
      `'sha256-${createHash('sha256').update(script, 'utf8').digest('base64')}'`,
  );
  cachedByDirectory.set(uiDistDir, { signature, sources });
  return sources;
};
