import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

describe('V2 UI Biome check', () => {
  it('passes for the V2 UI package', () => {
    const result = spawnSync(
      join(process.cwd(), 'node_modules/.bin/biome'),
      ['ci', '.'],
      {
        cwd: process.cwd(),
        encoding: 'utf8',
      },
    );
    const output = `${result.stdout ?? ''}${result.stderr ?? ''}`;

    expect(result.status, output).toBe(0);
  });
});
