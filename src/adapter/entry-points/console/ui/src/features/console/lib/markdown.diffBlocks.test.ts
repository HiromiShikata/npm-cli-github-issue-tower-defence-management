import { renderMarkdownToSafeHtml } from './markdown';

const parseHtml = (html: string): HTMLElement => {
  const container = document.createElement('div');
  container.innerHTML = html;
  return container;
};

describe('renderMarkdownToSafeHtml diff code blocks', () => {
  it('marks removed and added lines and leaves context lines without a span', () => {
    const container = parseHtml(
      renderMarkdownToSafeHtml(
        '```diff\n-old line\n+new line\n unchanged\n```',
      ),
    );
    const removed = container.querySelectorAll(
      'pre > code.language-diff > span.console-markdown-diff-line-removed',
    );
    const added = container.querySelectorAll(
      'pre > code.language-diff > span.console-markdown-diff-line-added',
    );
    expect(removed).toHaveLength(1);
    expect(removed[0].textContent).toBe('-old line\n');
    expect(added).toHaveLength(1);
    expect(added[0].textContent).toBe('+new line\n');
    expect(container.querySelector('code')?.textContent).toBe(
      '-old line\n+new line\n unchanged\n',
    );
  });

  it('colours diff lines inside a list item indented under the item', () => {
    const container = parseHtml(
      renderMarkdownToSafeHtml(
        '- sample item\n  ```diff\n  -old value\n  +new value\n   unchanged value\n  ```\n- next item',
      ),
    );
    const code = container.querySelector('li pre > code.language-diff');
    expect(code).not.toBeNull();
    expect(code?.textContent).toBe(
      '-old value\n+new value\n unchanged value\n',
    );
    expect(
      code?.querySelectorAll('.console-markdown-diff-line-removed'),
    ).toHaveLength(1);
    expect(
      code?.querySelectorAll('.console-markdown-diff-line-added'),
    ).toHaveLength(1);
  });

  it('keeps diff line text escaped', () => {
    const container = parseHtml(
      renderMarkdownToSafeHtml('```diff\n+<img src=x onerror=alert(1)>\n```'),
    );
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('code')?.textContent).toBe(
      '+<img src=x onerror=alert(1)>\n',
    );
  });

  it('renders a non-diff code block exactly as before', () => {
    expect(renderMarkdownToSafeHtml('```js\n-a\n+b\n```')).toBe(
      '<pre><code class="language-js">-a\n+b\n</code></pre>\n',
    );
  });
});
