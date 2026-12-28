/** @vitest-environment jsdom */

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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
