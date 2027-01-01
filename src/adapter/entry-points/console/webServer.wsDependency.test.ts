import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { mkdtempSync, mkdirSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const manifest: unknown = JSON.parse(
  readFileSync(join(__dirname, '../../../../package.json'), 'utf8'),
);

describe('WebSocket production dependency', () => {
  it('declares ws in production dependencies', () => {
    expect(manifest).toHaveProperty(['dependencies', 'ws']);
  });

  it('resolves ws when it is the only package in node_modules', () => {
    const root = mkdtempSync(join(tmpdir(), 'console-ws-'));
    try {
      mkdirSync(join(root, 'node_modules'));
      const packageRoot = join(
        createRequire(__filename).resolve('ws/package.json'),
        '..',
      );
      symlinkSync(packageRoot, join(root, 'node_modules', 'ws'), 'dir');
      const isolatedRequire = createRequire(join(root, 'index.js'));
      expect(isolatedRequire.resolve('ws')).toBe(
        createRequire(__filename).resolve('ws'),
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
