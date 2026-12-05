import fs from 'node:fs';
import path from 'node:path';

it('allows long unbroken table-cell content to wrap beside the sticky first column', () => {
  const css = fs.readFileSync(path.resolve(__dirname, '../index.css'), 'utf8');
  expect(css).toMatch(/\.console-markdown table[^{}]*\{[^}]*overflow-wrap:\s*anywhere/s);
});
