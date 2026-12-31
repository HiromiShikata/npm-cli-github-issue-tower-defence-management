import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  MERMAID_FRAME_RECEIVER_SCRIPT,
  toInlineScriptText,
} from './mermaidFrameInlineDocument';
import {
  readMermaidFrameReceiverScriptHashSource,
  readMermaidFrameScriptHashSource,
} from './mermaidFrameScriptHash';

describe('readMermaidFrameReceiverScriptHashSource', () => {
  it('hashes the exact receiver script text placed in srcdoc', () => {
    const expected = createHash('sha256')
      .update(toInlineScriptText(MERMAID_FRAME_RECEIVER_SCRIPT), 'utf8')
      .digest('base64');

    expect(readMermaidFrameReceiverScriptHashSource()).toBe(
      `'sha256-${expected}'`,
    );
  });
});

describe('readMermaidFrameScriptHashSource', () => {
  let uiDistDir: string;

  beforeEach(() => {
    uiDistDir = fs.mkdtempSync(path.join(os.tmpdir(), 'frame-hash-'));
    fs.mkdirSync(path.join(uiDistDir, 'assets'));
  });

  afterEach(() => {
    fs.rmSync(uiDistDir, { recursive: true, force: true });
  });

  it('is null when the build has no frame script', () => {
    expect(readMermaidFrameScriptHashSource(uiDistDir)).toBeNull();
  });

  it('is the hash of the script text the browser runs inline', () => {
    const script = 'a = "</script>";\r\nrun();';
    fs.writeFileSync(
      path.join(uiDistDir, 'assets', 'mermaid-frame.js'),
      script,
    );
    const expected = createHash('sha256')
      .update(toInlineScriptText(script), 'utf8')
      .digest('base64');

    expect(readMermaidFrameScriptHashSource(uiDistDir)).toBe(
      `'sha256-${expected}'`,
    );
  });

  it('follows the script when the build changes it', () => {
    const file = path.join(uiDistDir, 'assets', 'mermaid-frame.js');
    fs.writeFileSync(file, 'one();');
    const first = readMermaidFrameScriptHashSource(uiDistDir);
    fs.writeFileSync(file, 'two();two();');

    expect(readMermaidFrameScriptHashSource(uiDistDir)).not.toBe(first);
  });
});
