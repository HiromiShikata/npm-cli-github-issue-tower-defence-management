import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { readConsoleIndexScriptHashSources } from './consoleIndexScriptHash';

describe('readConsoleIndexScriptHashSources', () => {
  let uiDistDir: string;

  beforeEach(() => {
    uiDistDir = fs.mkdtempSync(path.join(os.tmpdir(), 'console-index-hash-'));
  });

  afterEach(() => {
    fs.rmSync(uiDistDir, { recursive: true, force: true });
  });

  it('returns no sources when the console bundle is absent', () => {
    expect(readConsoleIndexScriptHashSources(uiDistDir)).toEqual([]);
  });

  it('returns hashes for inline scripts and ignores external scripts', () => {
    const inlineScript = 'window.consolePreview = true;';
    const secondInlineScript = 'window.consolePreviewReady = true;';
    fs.writeFileSync(
      path.join(uiDistDir, 'index.html'),
      `<script src="/assets/app.js"></script><SCRIPT>${inlineScript}</SCRIPT><script>${secondInlineScript}</script>`,
    );

    const expectedSources = [inlineScript, secondInlineScript].map(
      (script) =>
        `'sha256-${createHash('sha256').update(script, 'utf8').digest('base64')}'`,
    );

    expect(readConsoleIndexScriptHashSources(uiDistDir)).toEqual(
      expectedSources,
    );
  });

  it('refreshes sources when index.html changes', () => {
    const indexFile = path.join(uiDistDir, 'index.html');
    fs.writeFileSync(indexFile, '<script>one();</script>');
    fs.utimesSync(
      indexFile,
      new Date('2026-01-01T00:00:00.000Z'),
      new Date('2026-01-01T00:00:00.000Z'),
    );
    const firstSources = readConsoleIndexScriptHashSources(uiDistDir);
    fs.writeFileSync(indexFile, '<script>two();</script>');
    fs.utimesSync(
      indexFile,
      new Date('2026-01-01T00:00:01.000Z'),
      new Date('2026-01-01T00:00:01.000Z'),
    );

    expect(readConsoleIndexScriptHashSources(uiDistDir)).not.toEqual(
      firstSources,
    );
  });
});
