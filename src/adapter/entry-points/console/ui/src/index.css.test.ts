import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const SRC_DIR = __dirname;
const INDEX_CSS_PATH = join(__dirname, 'index.css');

function walkTsxFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const fullPath = join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkTsxFiles(fullPath));
    } else if (
      entry.name.endsWith('.tsx') &&
      !entry.name.endsWith('.test.tsx') &&
      !entry.name.endsWith('.stories.tsx')
    ) {
      results.push(fullPath);
    }
  }
  return results;
}

function isModalOverlayComponent(content: string): boolean {
  return (
    content.includes('createPortal') &&
    /['"`]console-[a-z][a-z0-9-]*-(overlay|backdrop)['"`]/.test(content)
  );
}

function extractConsoleClassNames(content: string): string[] {
  const names: string[] = [];
  const consoleClassRe = /console-[a-z][a-z0-9-]+/g;

  for (const m of content.matchAll(
    /\bclassName\s*=\s*(?:"([^"]*?)"|'([^']*?)'|`([^`]*?)`|\{`([^`]*?)`\}|\{([^}]*)\})/g,
  )) {
    const val = m[1] ?? m[2] ?? m[3] ?? m[4] ?? m[5] ?? '';
    for (const inner of val.matchAll(consoleClassRe)) {
      names.push(inner[0]);
    }
  }

  for (const m of content.matchAll(
    /\.className\s*=\s*(?:"([^"]*?)"|'([^']*?)'|`([^`]*?)`)/g,
  )) {
    const val = m[1] ?? m[2] ?? m[3] ?? '';
    for (const inner of val.matchAll(consoleClassRe)) {
      names.push(inner[0]);
    }
  }

  return [...new Set(names)];
}

function loadDefinedCssClasses(cssContent: string): Set<string> {
  return new Set(
    [...cssContent.matchAll(/\.console-[a-z0-9][a-z0-9-]+/g)].map((m) =>
      m[0].slice(1),
    ),
  );
}

function extractCssRuleBlock(
  cssContent: string,
  selector: string,
): string | null {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = cssContent.match(new RegExp(`${escaped}\\s*\\{([^}]+)\\}`));
  return match ? match[1] : null;
}

describe('console CSS class contract', () => {
  it('sets margin-left: 4rem on console-tab-pjname to add visual breathing room to the left of the project selector equal to its own approximate width', () => {
    const css = readFileSync(INDEX_CSS_PATH, 'utf-8');
    const ruleBlock = extractCssRuleBlock(css, '.console-tab-pjname');
    expect(ruleBlock).not.toBeNull();
    expect(ruleBlock).toContain('margin-left: 4rem');
  });

  it('sets min-height: 0 on console-task-create-dialog-body to enable overflow-y scrolling when dialog is height-constrained in landscape orientation', () => {
    const css = readFileSync(INDEX_CSS_PATH, 'utf-8');
    const ruleBlock = extractCssRuleBlock(
      css,
      '.console-task-create-dialog-body',
    );
    expect(ruleBlock).not.toBeNull();
    expect(ruleBlock).toContain('min-height: 0');
  });

  it('bounds max-height of console-task-create-dialog by the dynamic viewport unit (100dvh) so the dialog footer with the Create button stays inside the visible area when the mobile browser toolbar is shown in landscape orientation', () => {
    const css = readFileSync(INDEX_CSS_PATH, 'utf-8');
    const ruleBlock = extractCssRuleBlock(css, '.console-task-create-dialog');
    expect(ruleBlock).not.toBeNull();
    expect(ruleBlock).toContain('max-height: calc(100dvh - 100px)');
  });

  it('sets overflow-y: auto on console-task-create-dialog and no longer clips it with overflow: hidden, so the whole dialog from the header through the Cancel/Create footer is one scroll container', () => {
    const css = readFileSync(INDEX_CSS_PATH, 'utf-8');
    const ruleBlock = extractCssRuleBlock(css, '.console-task-create-dialog');
    expect(ruleBlock).not.toBeNull();
    expect(ruleBlock).toContain('overflow-y: auto');
    expect(ruleBlock).not.toContain('overflow: hidden');
  });

  it('lets console-task-create-dialog-body grow and shrink with flex: 1 1 auto, keeps min-height: 0 and gives it its own overflow-y: auto scroll area so the footer with the Create button stays visible', () => {
    const css = readFileSync(INDEX_CSS_PATH, 'utf-8');
    const ruleBlock = extractCssRuleBlock(
      css,
      '.console-task-create-dialog-body',
    );
    expect(ruleBlock).not.toBeNull();
    expect(ruleBlock).toContain('flex: 1 1 auto');
    expect(ruleBlock).not.toContain('flex: none');
    expect(ruleBlock).toContain('min-height: 0');
    expect(ruleBlock).toContain('overflow-y: auto');
  });

  it('keeps flex-shrink: 0 on console-task-create-dialog-footer so the Create button is never compressed away', () => {
    const css = readFileSync(INDEX_CSS_PATH, 'utf-8');
    const ruleBlock = extractCssRuleBlock(
      css,
      '.console-task-create-dialog-footer',
    );
    expect(ruleBlock).not.toBeNull();
    expect(ruleBlock).toContain('flex-shrink: 0');
  });

  it.each([
    [
      'caps the height at one third of the dynamic viewport',
      'max-height: calc(100dvh / 3)',
    ],
    ['scrolls the entries that do not fit inside the list', 'overflow-y: auto'],
    ['keeps at least 64px of list height', 'min-height: 64px'],
    [
      'lets the list shrink so the Create button stays in the viewport',
      'flex-shrink: 1',
    ],
  ])(
    'console-task-create-dialog-story-list %s with %s',
    (_description, declaration) => {
      const css = readFileSync(INDEX_CSS_PATH, 'utf-8');
      const ruleBlock = extractCssRuleBlock(
        css,
        '.console-task-create-dialog-story-list',
      );
      expect(ruleBlock).not.toBeNull();
      expect(ruleBlock).toContain(declaration);
    },
  );

  it('does not declare flex-shrink: 0 on console-task-create-dialog-story-list', () => {
    const css = readFileSync(INDEX_CSS_PATH, 'utf-8');
    const ruleBlock = extractCssRuleBlock(
      css,
      '.console-task-create-dialog-story-list',
    );
    expect(ruleBlock).not.toBeNull();
    expect(ruleBlock).not.toContain('flex-shrink: 0');
  });

  it('declares no max-height and no overflow-y on console-task-create-dialog-option-list so the Story and Agent lists show every option without a nested scroll inside the dialog', () => {
    const css = readFileSync(INDEX_CSS_PATH, 'utf-8');
    const ruleBlock = extractCssRuleBlock(
      css,
      '.console-task-create-dialog-option-list',
    );
    expect(ruleBlock).not.toBeNull();
    expect(ruleBlock).not.toContain('max-height');
    expect(ruleBlock).not.toContain('overflow-y');
  });

  it('keeps flex-shrink: 0 on console-task-create-dialog-option-list, the base rule the Agent list uses', () => {
    const css = readFileSync(INDEX_CSS_PATH, 'utf-8');
    const ruleBlock = extractCssRuleBlock(
      css,
      '.console-task-create-dialog-option-list',
    );
    expect(ruleBlock).not.toBeNull();
    expect(ruleBlock).toContain('flex-shrink: 0');
  });

  it('sets minimum 8px vertical padding on console-tab-project-link to provide an adequate tap target for the GitHub project icon link', () => {
    const css = readFileSync(INDEX_CSS_PATH, 'utf-8');
    const ruleBlock = extractCssRuleBlock(css, '.console-tab-project-link');
    expect(ruleBlock).not.toBeNull();
    const paddingMatch = (ruleBlock as string).match(/padding:\s*([^;]+)/);
    expect(paddingMatch).not.toBeNull();
    const parts = (paddingMatch as RegExpMatchArray)[1].trim().split(/\s+/);
    const verticalPx = parseInt(parts[0], 10);
    expect(verticalPx).toBeGreaterThanOrEqual(8);
  });

  it('sets minimum 8px vertical padding on console-timer-settings-button to provide an adequate tap target for the timer settings icon button', () => {
    const css = readFileSync(INDEX_CSS_PATH, 'utf-8');
    const ruleBlock = extractCssRuleBlock(
      css,
      '.console-timer-settings-button',
    );
    expect(ruleBlock).not.toBeNull();
    const paddingMatch = (ruleBlock as string).match(/padding:\s*([^;]+)/);
    expect(paddingMatch).not.toBeNull();
    const parts = (paddingMatch as RegExpMatchArray)[1].trim().split(/\s+/);
    const verticalPx = parseInt(parts[0], 10);
    expect(verticalPx).toBeGreaterThanOrEqual(8);
  });

  it('sets minimum 8px vertical padding on console-tab-settings-button to provide an adequate tap target for the settings gear icon button', () => {
    const css = readFileSync(INDEX_CSS_PATH, 'utf-8');
    const ruleBlock = extractCssRuleBlock(css, '.console-tab-settings-button');
    expect(ruleBlock).not.toBeNull();
    const paddingMatch = (ruleBlock as string).match(/padding:\s*([^;]+)/);
    expect(paddingMatch).not.toBeNull();
    const parts = (paddingMatch as RegExpMatchArray)[1].trim().split(/\s+/);
    const verticalPx = parseInt(parts[0], 10);
    expect(verticalPx).toBeGreaterThanOrEqual(8);
  });

  it('sets minimum 8px vertical padding on console-task-create-button to provide an adequate tap target for the new task icon button', () => {
    const css = readFileSync(INDEX_CSS_PATH, 'utf-8');
    const ruleBlock = extractCssRuleBlock(css, '.console-task-create-button');
    expect(ruleBlock).not.toBeNull();
    const paddingMatch = (ruleBlock as string).match(/padding:\s*([^;]+)/);
    expect(paddingMatch).not.toBeNull();
    const parts = (paddingMatch as RegExpMatchArray)[1].trim().split(/\s+/);
    const verticalPx = parseInt(parts[0], 10);
    expect(verticalPx).toBeGreaterThanOrEqual(8);
  });

  it('sets margin: 0.5em 0 on console-markdown p so consecutive paragraphs render with a visible vertical gap, matching the separation GitHub.com renders for the same Markdown', () => {
    const css = readFileSync(INDEX_CSS_PATH, 'utf-8');
    const ruleBlock = extractCssRuleBlock(css, '.console-markdown p');
    expect(ruleBlock).not.toBeNull();
    expect(ruleBlock).toContain('margin: 0.5em 0');
  });

  it('sets flex: 0 1 auto, min-width: 0, overflow: hidden, white-space: nowrap, and text-overflow: ellipsis on console-error-toast-title so the title truncates with ellipsis instead of wrapping at narrow viewports', () => {
    const css = readFileSync(INDEX_CSS_PATH, 'utf-8');
    const ruleBlock = extractCssRuleBlock(css, '.console-error-toast-title');
    expect(ruleBlock).not.toBeNull();
    expect(ruleBlock).toContain('flex: 0 1 auto');
    expect(ruleBlock).toContain('min-width: 0');
    expect(ruleBlock).toContain('overflow: hidden');
    expect(ruleBlock).toContain('white-space: nowrap');
    expect(ruleBlock).toContain('text-overflow: ellipsis');
  });

  it('defines a CSS rule in index.css for every console-* class name used in portal overlay components', () => {
    const definedClasses = loadDefinedCssClasses(
      readFileSync(INDEX_CSS_PATH, 'utf-8'),
    );
    const missingEntries: { file: string; className: string }[] = [];

    for (const filePath of walkTsxFiles(SRC_DIR)) {
      const content = readFileSync(filePath, 'utf-8');
      if (!isModalOverlayComponent(content)) continue;

      const relPath = filePath.replace(`${SRC_DIR}/`, '');
      for (const className of extractConsoleClassNames(content)) {
        if (!definedClasses.has(className)) {
          missingEntries.push({ file: relPath, className });
        }
      }
    }

    expect(missingEntries).toEqual([]);
  });

  it('defines a CSS rule in index.css for every console-* class name used in all non-modal inline TSX components', () => {
    const css = readFileSync(INDEX_CSS_PATH, 'utf-8');
    const definedClasses = loadDefinedCssClasses(css);
    const missingEntries: { file: string; className: string }[] = [];

    for (const filePath of walkTsxFiles(SRC_DIR)) {
      const content = readFileSync(filePath, 'utf-8');
      if (isModalOverlayComponent(content)) continue;

      const relPath = filePath.replace(`${SRC_DIR}/`, '');
      for (const className of extractConsoleClassNames(content)) {
        if (className.endsWith('-')) continue;
        if (!definedClasses.has(className)) {
          missingEntries.push({ file: relPath, className });
        }
      }
    }

    expect(missingEntries).toEqual([]);
  });

  it('applies anywhere overflow wrapping to markdown tables and their cells', () => {
    const style = document.createElement('style');
    style.textContent = readFileSync(INDEX_CSS_PATH, 'utf8');
    document.head.append(style);
    const table = document.createElement('table');
    table.className = 'console-markdown';
    table.innerHTML =
      '<tbody><tr><th>header</th><td>an-unbroken-cell-value</td></tr></tbody>';
    document.body.append(table);

    const rules = [...document.styleSheets]
      .flatMap((sheet) => [...sheet.cssRules])
      .filter((rule): rule is CSSStyleRule => rule instanceof CSSStyleRule);
    const overflowWraps = rules
      .filter((rule) =>
        rule.selectorText
          .split(',')
          .some(
            (selector) =>
              selector.trim() === '.console-markdown table' ||
              selector.trim() === '.console-markdown th' ||
              selector.trim() === '.console-markdown td',
          ),
      )
      .map((rule) => rule.style.getPropertyValue('overflow-wrap'))
      .filter((value) => value !== '');

    expect(overflowWraps).toEqual(['anywhere', 'anywhere']);

    style.remove();
    table.remove();
  });
});
