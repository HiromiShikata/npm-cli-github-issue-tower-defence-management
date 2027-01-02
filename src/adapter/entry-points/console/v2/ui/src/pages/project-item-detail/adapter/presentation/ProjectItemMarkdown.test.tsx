/** @vitest-environment jsdom */

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProjectItemMarkdownReferences } from './ProjectItemIssueReference';
import { ProjectItemMarkdown } from './ProjectItemMarkdown';

vi.mock('mermaid', () => ({
  default: {
    initialize: vi.fn(),
    render: vi.fn(async () => ({ svg: '<svg></svg>' })),
  },
}));

const flush = async (): Promise<void> => {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
};

describe('ProjectItemMarkdown block elements', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  const mount = async (body: string): Promise<HTMLElement> => {
    await act(async () => {
      root.render(<ProjectItemMarkdown body={body} />);
    });
    await flush();
    return container;
  };

  it('renders nested unordered items inside their parent item', async () => {
    const root = await mount('- a\n  - b\n    - c\n- d');
    const topItems = root.querySelectorAll('.console-markdown > ul > li');
    expect(topItems).toHaveLength(2);
    expect(topItems[0].firstChild?.textContent).toBe('a');
    expect(topItems[0].querySelectorAll('ul > li')).toHaveLength(2);
    expect(topItems[1].textContent).toBe('d');
  });

  it.each([
    { body: '- [ ] open\n- [x] done', checked: [false, true] },
    { body: '1. [X] first\n2. [ ] second', checked: [true, false] },
  ])(
    'renders task items as disabled checkboxes: $body',
    async ({ body, checked }) => {
      const root = await mount(body);
      const boxes = Array.from(
        root.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'),
      );
      expect(boxes.map((box) => box.checked)).toEqual(checked);
      expect(boxes.every((box) => box.disabled)).toBe(true);
    },
  );

  it('maps enabled task clicks to checkbox indexes while ignoring both fence styles', async () => {
    const toggles: number[] = [];
    const body = [
      '```',
      '- [ ] fenced backtick',
      '```',
      '~~~',
      '- [ ] fenced tilde',
      '~~~',
      '- [ ] parent',
      '  - [ ] nested',
      '1. [ ] ordered',
    ].join('\n');
    await act(async () => {
      root.render(
        <ProjectItemMarkdown
          body={body}
          onToggleTask={(checkboxIndex: number) => toggles.push(checkboxIndex)}
        />,
      );
    });
    const boxes = Array.from(
      container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'),
    );
    expect(boxes).toHaveLength(3);
    for (const box of boxes) box.click();
    expect(toggles).toEqual([0, 1, 2]);
  });

  it('renders a copy button next to each fenced code block', async () => {
    const root = await mount('```ts\nconst a = 1;\n```');
    const block = root.querySelector('.console-markdown-code-block');
    expect(
      block?.querySelector('button.console-copy-code-button')?.textContent,
    ).toBe('Copy code');
    expect(block?.querySelector('pre > code')?.textContent).toBe(
      'const a = 1;',
    );
  });

  it('renders a mermaid fence as a diagram and not as code', async () => {
    const root = await mount('```mermaid\ngraph TD\nA-->B\n```');
    expect(root.querySelector('pre')).toBeNull();
    expect(root.querySelector('.console-mermaid-enlarge')).not.toBeNull();
  });

  it.each([
    {
      name: 'a script element',
      body: '<script>window.__pwned = true</script>',
      selector: 'script',
    },
    {
      name: 'an image with an onerror handler',
      body: '<img src="https://example.com/a.png" onerror="alert(1)">',
      selector: 'img[onerror]',
    },
    {
      name: 'a javascript link in raw HTML',
      body: '<a href="javascript:alert(1)">x</a>',
      selector: 'a[href^="javascript"]',
    },
    {
      name: 'a style element',
      body: '<style>body{display:none}</style>',
      selector: 'style',
    },
  ])('strips $name from raw HTML', async ({ body, selector }) => {
    const root = await mount(body);
    expect(root.querySelector('.console-markdown-html')).not.toBeNull();
    expect(root.querySelectorAll(selector)).toHaveLength(0);
    expect(Reflect.get(window, '__pwned')).toBeUndefined();
  });

  it('replaces a raw HTML image from a non-GitHub host instead of loading it', async () => {
    const root = await mount('<img src="https://example.com/fictional.png">');
    expect(root.querySelector('img[src^="https://example.com"]')).toBeNull();
  });

  it('keeps a details block from raw HTML', async () => {
    const root = await mount(
      '<details>\n<summary>More</summary>\nHidden\n</details>',
    );
    expect(
      root.querySelector('.console-markdown-html details > summary')
        ?.textContent,
    ).toBe('More');
  });

  it('keeps a javascript link written in markdown as plain text', async () => {
    const root = await mount('[x](javascript:alert(1))');
    expect(root.querySelector('a')).toBeNull();
  });
});

describe('ProjectItemMarkdown inline elements V1 parity', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  const mount = async (body: string): Promise<HTMLDivElement> => {
    await act(async () => {
      root.render(<ProjectItemMarkdown body={body} />);
    });
    await flush();
    return container;
  };

  it.each([
    ['strikethrough', 'a ~~struck~~ word', 'del', 'struck'],
    [
      'bare https URL',
      'see https://example.com/page.',
      'a',
      'https://example.com/page',
    ],
    ['inline raw HTML pair', 'press <kbd>Ctrl</kbd> now', 'kbd', 'Ctrl'],
  ])('renders %s as an element', async (_label, body, tagName, text) => {
    const rendered = await mount(body);
    const element = rendered.querySelector(tagName);
    expect(element?.textContent).toBe(text);
  });

  it('opens a bare URL in a new tab, as a markdown link does', async () => {
    const rendered = await mount('https://example.com/page');
    const anchor = rendered.querySelector('a');
    expect(anchor?.getAttribute('target')).toBe('_blank');
    expect(anchor?.getAttribute('rel')).toBe('noreferrer');
  });

  it('turns a single newline inside a paragraph into a line break', async () => {
    const rendered = await mount('first line\nsecond line');
    expect(rendered.querySelectorAll('p br')).toHaveLength(1);
  });

  it('does not turn a bare javascript URL into a link', async () => {
    const rendered = await mount('javascript:alert(1)');
    expect(rendered.querySelector('a')).toBeNull();
  });

  it('aligns table cells from the separator row', async () => {
    const rendered = await mount(
      '| Name | Count |\n| :--- | ---: |\n| Alpha | 181 |',
    );
    const headerCells = rendered.querySelectorAll('th');
    const bodyCells = rendered.querySelectorAll('td');
    expect(headerCells[0].style.textAlign).toBe('left');
    expect(headerCells[1].style.textAlign).toBe('right');
    expect(bodyCells[1].style.textAlign).toBe('right');
  });
});

describe('ProjectItemMarkdown inline code copy', () => {
  it('copies the inline code text when its button is clicked', async () => {
    vi.resetModules();
    const clipboard = await import('./ProjectItemClipboard');
    const copySpy = vi
      .spyOn(clipboard, 'copyTextToClipboard')
      .mockResolvedValue(undefined);
    const markdownModule = await import('./ProjectItemMarkdown');
    const Markdown = markdownModule.ProjectItemMarkdown;
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    await act(async () => {
      root.render(<Markdown body="run `npm test` now" />);
    });
    await flush();
    const trigger = container.querySelector<HTMLButtonElement>(
      '.console-inline-code-copy-trigger',
    );
    expect(trigger?.textContent).toBe('npm test');
    await act(async () => {
      trigger?.click();
    });
    expect(copySpy).toHaveBeenCalledWith('npm test');
    act(() => root.unmount());
    container.remove();
  });
});

describe('ProjectItemMarkdown emoji and issue number references', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  const mount = async (
    body: string,
    references?: ProjectItemMarkdownReferences,
  ): Promise<HTMLElement> => {
    await act(async () => {
      root.render(<ProjectItemMarkdown body={body} references={references} />);
    });
    await flush();
    return container.querySelector('.console-markdown') as HTMLElement;
  };

  it('replaces emoji shortcodes in text and leaves code spans as written', async () => {
    const cases: Array<{ body: string; expected: string }> = [
      { body: ':tada: done', expected: '🎉 done' },
      { body: 'use `:tada:` here', expected: 'use :tada: here' },
      { body: ':no-such-name:', expected: ':no-such-name:' },
    ];
    for (const { body, expected } of cases) {
      const element = await mount(body);
      expect(element.textContent).toContain(expected);
    }
  });

  it('links a bare issue number to the issue of the item repository', async () => {
    const element = await mount('see #12', {
      repositoryNameWithOwner: 'o/r',
      titles: new Map(),
      itemUrl: null,
    });
    const link = element.querySelector('a');
    expect(link?.getAttribute('href')).toBe('https://github.com/o/r/issues/12');
    expect(link?.textContent).toBe('#12');
    expect(link?.className).toContain('console-markdown-reference-plain');
  });

  it('shows the title and number of a referenced issue that is known', async () => {
    const element = await mount('see #12', {
      repositoryNameWithOwner: 'o/r',
      titles: new Map([['o/r#12', 'Fix login']]),
      itemUrl: null,
    });
    const link = element.querySelector('a');
    expect(link?.textContent).toBe('Fix login#12');
    expect(link?.getAttribute('target')).toBe('_blank');
  });

  it('links owner/repo#number to its issue, and a bare #number without a repository stays text', async () => {
    const cases: Array<{
      body: string;
      repositoryNameWithOwner: string | null;
      href: string | null;
    }> = [
      {
        body: 'x a/b#3 y',
        repositoryNameWithOwner: null,
        href: 'https://github.com/a/b/issues/3',
      },
      { body: 'see #12', repositoryNameWithOwner: null, href: null },
      { body: 'x#5 and foo/#1', repositoryNameWithOwner: 'o/r', href: null },
    ];
    for (const { body, repositoryNameWithOwner, href } of cases) {
      const element = await mount(body, {
        repositoryNameWithOwner,
        titles: new Map(),
        itemUrl: null,
      });
      const link = element.querySelector('a');
      expect(link?.getAttribute('href') ?? null).toBe(href);
    }
  });

  it('shows the title of a pasted issue URL, keeping the URL as the fallback text', async () => {
    const withTitle = await mount('https://github.com/o/r/issues/12', {
      repositoryNameWithOwner: null,
      titles: new Map([['o/r#12', 'Fix login']]),
      itemUrl: null,
    });
    expect(withTitle.querySelector('a')?.textContent).toBe('Fix login#12');

    const withoutTitle = await mount('https://github.com/o/r/issues/12', {
      repositoryNameWithOwner: null,
      titles: new Map(),
      itemUrl: null,
    });
    expect(withoutTitle.querySelector('a')?.textContent).toBe(
      'https://github.com/o/r/issues/12',
    );
  });
});

describe('ProjectItemMarkdown images, local attachments and videos', () => {
  let container: HTMLDivElement;
  let root: Root;
  const itemUrl = 'https://github.com/o/r/issues/1';
  const references: ProjectItemMarkdownReferences = {
    repositoryNameWithOwner: 'o/r',
    titles: new Map(),
    itemUrl,
  };

  beforeEach(() => {
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  const mount = async (body: string): Promise<HTMLElement> => {
    await act(async () => {
      root.render(<ProjectItemMarkdown body={body} references={references} />);
    });
    await flush();
    return container.querySelector('.console-markdown') as HTMLElement;
  };

  it('routes each image source to the route that serves it, or shows a link', async () => {
    const cases: Array<{
      body: string;
      imageSrcPrefix: string | null;
      linkHref: string | null;
    }> = [
      {
        body: '![shot](https://github.com/user-attachments/assets/a1)',
        imageSrcPrefix: '/v2/api/img?url=',
        linkHref: null,
      },
      {
        body: '![shot](server-attachment:0f1e)',
        imageSrcPrefix: '/v2/api/attachment-local?id=0f1e',
        linkHref: null,
      },
      {
        body: '![shot](https://example.com/a.png)',
        imageSrcPrefix: null,
        linkHref: 'https://example.com/a.png',
      },
    ];
    for (const { body, imageSrcPrefix, linkHref } of cases) {
      const element = await mount(body);
      const src = element.querySelector('img')?.getAttribute('src') ?? null;
      if (imageSrcPrefix === null) {
        expect(src).toBeNull();
      } else {
        expect(src?.startsWith(imageSrcPrefix)).toBe(true);
      }
      expect(element.querySelector('a')?.getAttribute('href') ?? null).toBe(
        linkHref,
      );
    }
  });

  it('plays a bare attachment line as a video through the media route', async () => {
    const element = await mount(
      'https://github.com/user-attachments/assets/v1',
    );
    const video = element.querySelector('video');
    expect(video?.getAttribute('src')).toContain('/v2/api/media?url=');
    expect(element.querySelector('a')).toBeNull();
  });

  it('shows the attachment as a link once the browser cannot play it', async () => {
    const element = await mount(
      'https://github.com/user-attachments/assets/v1',
    );
    const video = element.querySelector('video');
    await act(async () => {
      video?.dispatchEvent(new Event('error'));
    });
    await flush();
    expect(element.querySelector('video')).toBeNull();
    expect(element.querySelector('a')?.getAttribute('href')).toBe(
      'https://github.com/user-attachments/assets/v1',
    );
  });
});
