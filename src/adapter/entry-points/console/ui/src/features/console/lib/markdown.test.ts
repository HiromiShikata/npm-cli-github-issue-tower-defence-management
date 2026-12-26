import {
  type ConsoleMarkdownSegment,
  hasMermaidFence,
  renderMarkdownToSafeHtml,
  splitMarkdownSegments,
} from './markdown';

const stripKey = (segment: ConsoleMarkdownSegment): Record<string, unknown> => {
  if (segment.kind === 'mermaid') {
    return { kind: segment.kind, code: segment.code };
  }
  return { kind: segment.kind, source: segment.source };
};

describe('renderMarkdownToSafeHtml', () => {
  it('resolves a server attachment image to the local attachment endpoint', () => {
    const html = renderMarkdownToSafeHtml(
      '![image](server-attachment:aaaaaaaa-0000-4000-8000-000000000001)',
    );

    expect(html).toContain(
      'src="/api/attachment-local?id=aaaaaaaa-0000-4000-8000-000000000001"',
    );
  });

  it('renders headings and lists', () => {
    const html = renderMarkdownToSafeHtml('# Title\n\n- one\n- two');
    expect(html).toContain('<h1');
    expect(html).toContain('<li>one</li>');
  });

  it('renders GitHub-flavored markdown tables', () => {
    const html = renderMarkdownToSafeHtml(
      '| Name | Value |\n| --- | --- |\n| one | 1 |',
    );
    expect(html).toContain('<table>');
    expect(html).toContain('<th>Name</th>');
    expect(html).toContain('<td>one</td>');
  });

  it('strips script tags via DOMPurify', () => {
    const html = renderMarkdownToSafeHtml(
      'before <script>alert(1)</script> after',
    );
    expect(html).not.toContain('<script>');
    expect(html).not.toContain('alert(1)');
  });

  it('strips event-handler attributes', () => {
    const html = renderMarkdownToSafeHtml('<img src="x" onerror="alert(1)">');
    expect(html).not.toContain('onerror');
  });

  it('returns an empty string for blank input', () => {
    expect(renderMarkdownToSafeHtml('   ')).toBe('');
  });

  it('renders GitHub emoji shortcodes as Unicode emoji glyphs', () => {
    const html = renderMarkdownToSafeHtml(':magic_wand: :sparkles: :rocket:');
    expect(html).toContain('🪄');
    expect(html).toContain('✨');
    expect(html).toContain('🚀');
    expect(html).not.toContain(':magic_wand:');
    expect(html).not.toContain(':sparkles:');
    expect(html).not.toContain(':rocket:');
  });

  it('links a bare #N reference to the provided repo issues path', () => {
    const html = renderMarkdownToSafeHtml('close #127', {
      owner: 'HiromiShikata',
      repo: 'npm-cli-github-issue-tower-defence-management',
    });
    expect(html).toContain(
      '<a href="https://github.com/HiromiShikata/npm-cli-github-issue-tower-defence-management/issues/127" target="_blank" rel="noopener noreferrer">#127</a>',
    );
  });

  it('keeps a bare #N reference as plain text when no repo context is given', () => {
    const html = renderMarkdownToSafeHtml('close #127');
    expect(html).toContain('#127');
    expect(html).not.toContain('<a ');
  });

  it('keeps a full GitHub URL as a rendered link', () => {
    const html = renderMarkdownToSafeHtml(
      'see https://github.com/HiromiShikata/npm-cli-github-issue-tower-defence-management/issues/42',
      {
        owner: 'HiromiShikata',
        repo: 'npm-cli-github-issue-tower-defence-management',
      },
    );
    expect(html).toContain(
      'href="https://github.com/HiromiShikata/npm-cli-github-issue-tower-defence-management/issues/42"',
    );
  });

  it('preserves the href attribute on issue reference anchors after sanitization', () => {
    const html = renderMarkdownToSafeHtml('resolves #9', {
      owner: 'owner',
      repo: 'repo',
    });
    expect(html).toContain('href="https://github.com/owner/repo/issues/9"');
  });

  it('links an owner/repo#N reference to the referenced repository issues path', () => {
    const html = renderMarkdownToSafeHtml(
      '- close other-owner/other-repo#1547',
      {
        owner: 'owner',
        repo: 'repo',
      },
    );
    expect(html).toContain(
      'href="https://github.com/other-owner/other-repo/issues/1547"',
    );
    expect(html).toContain('>other-owner/other-repo#1547</a>');
  });

  it('does not link the number of an owner/repo#N reference to the displayed repository', () => {
    const html = renderMarkdownToSafeHtml(
      '- close other-owner/other-repo#1547',
      {
        owner: 'owner',
        repo: 'repo',
      },
    );
    expect(html).not.toContain('https://github.com/owner/repo/issues/1547');
  });

  it('links an owner/repo#N reference even when no repo context is given', () => {
    const html = renderMarkdownToSafeHtml('close other-owner/other-repo#1547');
    expect(html).toContain(
      'href="https://github.com/other-owner/other-repo/issues/1547"',
    );
  });

  it('keeps a URL ending in a numeric fragment as a single link', () => {
    const html = renderMarkdownToSafeHtml(
      'see https://github.com/other-owner/other-repo#123',
      {
        owner: 'owner',
        repo: 'repo',
      },
    );
    expect(html).toContain(
      'href="https://github.com/other-owner/other-repo#123"',
    );
    expect(html).not.toContain(
      'href="https://github.com/other-owner/other-repo/issues/123"',
    );
  });
});

describe('splitMarkdownSegments', () => {
  it('separates a mermaid fence from surrounding markdown', () => {
    const segments = splitMarkdownSegments(
      'intro\n\n```mermaid\ngraph TD; A-->B;\n```\n\noutro',
    );
    expect(segments.map(stripKey)).toEqual([
      { kind: 'markdown', source: 'intro\n' },
      { kind: 'mermaid', code: 'graph TD; A-->B;' },
      { kind: 'markdown', source: '\noutro' },
    ]);
    expect(new Set(segments.map((segment) => segment.key)).size).toBe(3);
  });

  it('keeps plain markdown as a single segment', () => {
    const segments = splitMarkdownSegments('just text');
    expect(segments.map(stripKey)).toEqual([
      { kind: 'markdown', source: 'just text' },
    ]);
  });

  it('keeps an unterminated mermaid fence as markdown', () => {
    const segments = splitMarkdownSegments('```mermaid\ngraph TD; A-->B;');
    expect(segments.map(stripKey)).toEqual([
      { kind: 'markdown', source: '```mermaid\ngraph TD; A-->B;' },
    ]);
  });

  it('keeps a regular fenced code block as a single markdown segment', () => {
    const segments = splitMarkdownSegments('```ts\nconst answer = 42;\n```');
    expect(segments.map(stripKey)).toEqual([
      { kind: 'markdown', source: '```ts\nconst answer = 42;\n```' },
    ]);
    const html = renderMarkdownToSafeHtml(
      (segments[0] as { source: string }).source,
    );
    expect(html).toContain('<pre>');
    expect(html).toContain('<code');
    expect(html).toContain('const answer = 42;');
    expect(html).not.toContain('```');
  });

  it('does not treat a mermaid fence inside a regular code block as a diagram', () => {
    const segments = splitMarkdownSegments(
      '```text\n```mermaid\ngraph TD; A-->B;\n```\n```',
    );
    expect(segments.map(stripKey)).toEqual([
      {
        kind: 'markdown',
        source: '```text\n```mermaid\ngraph TD; A-->B;\n```\n```',
      },
    ]);
  });

  it('separates a mermaid fence from a following regular code fence', () => {
    const segments = splitMarkdownSegments(
      'intro\n\n```mermaid\ngraph TD; A-->B;\n```\n\n```ts\nconst answer = 42;\n```',
    );
    expect(segments.map(stripKey)).toEqual([
      { kind: 'markdown', source: 'intro\n' },
      { kind: 'mermaid', code: 'graph TD; A-->B;' },
      { kind: 'markdown', source: '\n```ts\nconst answer = 42;\n```' },
    ]);
    const codeSegment = segments[2] as { source: string };
    const html = renderMarkdownToSafeHtml(codeSegment.source);
    expect(html).toContain('<pre>');
    expect(html).toContain('<code');
    expect(html).not.toContain('```');
  });

  it('keeps an unterminated regular fence as markdown', () => {
    const segments = splitMarkdownSegments('```ts\nconst answer = 42;');
    expect(segments.map(stripKey)).toEqual([
      { kind: 'markdown', source: '```ts\nconst answer = 42;' },
    ]);
  });
});

describe('hasMermaidFence', () => {
  it('detects a mermaid fence', () => {
    expect(hasMermaidFence('```mermaid\ngraph TD; A-->B;\n```')).toBe(true);
  });

  it('returns false without a mermaid fence', () => {
    expect(hasMermaidFence('```ts\nconst a = 1;\n```')).toBe(false);
  });
});

describe('renderMarkdownToSafeHtml task-list checkbox interactivity support', () => {
  const parseCheckboxes = (html: string): HTMLInputElement[] => {
    const container = document.createElement('div');
    container.innerHTML = html;
    return Array.from(
      container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'),
    );
  };

  it('adds a 0-based data-checkbox-index attribute to each rendered checkbox in document order while keeping checked/disabled attributes unchanged', () => {
    const html = renderMarkdownToSafeHtml('- [ ] a\n- [x] b');
    const checkboxes = parseCheckboxes(html);
    expect(checkboxes).toHaveLength(2);
    expect(checkboxes[0].getAttribute('data-checkbox-index')).toBe('0');
    expect(checkboxes[0].disabled).toBe(true);
    expect(checkboxes[0].checked).toBe(false);
    expect(checkboxes[1].getAttribute('data-checkbox-index')).toBe('1');
    expect(checkboxes[1].disabled).toBe(true);
    expect(checkboxes[1].checked).toBe(true);
  });

  it('numbers checkboxes across separate list blocks in top-to-bottom document order', () => {
    const html = renderMarkdownToSafeHtml(
      '- [ ] first list item\n\nSome paragraph in between.\n\n- [x] second list item',
    );
    const checkboxes = parseCheckboxes(html);
    expect(checkboxes).toHaveLength(2);
    expect(checkboxes[0].getAttribute('data-checkbox-index')).toBe('0');
    expect(checkboxes[1].getAttribute('data-checkbox-index')).toBe('1');
  });
});

describe('renderMarkdownToSafeHtml link targets', () => {
  it('opens an autolinked url in a new tab', () => {
    const html = renderMarkdownToSafeHtml('https://example.com/doc');
    expect(html).toContain('target="_blank"');
    expect(html).toContain('rel="noopener noreferrer"');
  });

  it('opens an inline markdown link in a new tab', () => {
    const html = renderMarkdownToSafeHtml('[doc](https://example.com/doc)');
    expect(html).toContain('target="_blank"');
    expect(html).toContain('rel="noopener noreferrer"');
  });

  it('opens an issue reference link in a new tab', () => {
    const html = renderMarkdownToSafeHtml('see #12', {
      owner: 'demo',
      repo: 'repo',
    });
    expect(html).toContain('https://github.com/demo/repo/issues/12');
    expect(html).toContain('target="_blank"');
  });
});

describe('renderMarkdownToSafeHtml CSP-compatible output', () => {
  it('shows a non-allowed external image as a link to its original url', () => {
    const html = renderMarkdownToSafeHtml(
      '![diagram](https://example.com/diagram.png)',
    );
    expect(html).not.toContain('<img');
    expect(html).toContain(
      '<a href="https://example.com/diagram.png" target="_blank" rel="noopener noreferrer">diagram</a>',
    );
  });

  it('keeps a GitHub user-attachments image as an image', () => {
    const html = renderMarkdownToSafeHtml(
      '![shot](https://github.com/user-attachments/assets/abc)',
    );
    expect(html).toContain('<img');
    expect(html).toContain('https://github.com/user-attachments/assets/abc');
  });
});

describe('renderMarkdownToSafeHtml video sources', () => {
  it('shows a video on a non-GitHub host as a link to its original url', () => {
    const html = renderMarkdownToSafeHtml(
      '<video src="https://example.com/demo.mp4" controls></video>',
    );
    expect(html).not.toContain('<video');
    expect(html).toContain(
      '<a href="https://example.com/demo.mp4" target="_blank" rel="noopener noreferrer">https://example.com/demo.mp4</a>',
    );
  });

  it('keeps a video on a GitHub host as a playable video', () => {
    const html = renderMarkdownToSafeHtml(
      '<video src="https://github.com/user-attachments/assets/abc" controls></video>',
    );
    expect(html).toContain('<video');
    expect(html).toContain('https://github.com/user-attachments/assets/abc');
  });
});

describe('renderMarkdownToSafeHtml inline style removal', () => {
  it('removes style attributes from raw html so the console policy does not block them', () => {
    const html = renderMarkdownToSafeHtml('<p style="color:red">styled</p>');
    expect(html).not.toContain('style=');
    expect(html).toContain('styled');
  });

  it('removes style elements from raw html', () => {
    const html = renderMarkdownToSafeHtml(
      '<style>p{color:blue}</style>\n\ntext',
    );
    expect(html).not.toContain('<style');
    expect(html).toContain('text');
  });
});
