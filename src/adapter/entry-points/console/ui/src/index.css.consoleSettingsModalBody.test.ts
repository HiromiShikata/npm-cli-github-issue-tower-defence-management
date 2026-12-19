import { readFileSync } from 'node:fs';
import { join } from 'node:path';

describe('console settings modal body stylesheet', () => {
  it('allows the modal body to shrink and scroll vertically', () => {
    const css = readFileSync(join(__dirname, 'index.css'), 'utf8');
    const rule = css.match(/\.console-settings-modal-body\s*\{[^}]*\}/)?.[0];
    expect(rule).toBeDefined();
    const style = document.createElement('style');
    style.textContent = rule as string;
    document.head.append(style);
    const body = document.createElement('div');
    body.className = 'console-settings-modal-body';
    document.body.append(body);
    const computed = getComputedStyle(body);
    expect(computed.overflowY).toBe('auto');
    expect(computed.minHeight).toBe('0px');
  });
});
