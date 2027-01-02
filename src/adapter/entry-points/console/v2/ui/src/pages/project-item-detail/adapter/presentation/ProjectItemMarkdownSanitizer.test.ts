/** @vitest-environment jsdom */

import { describe, expect, it } from 'vitest';
import { sanitizeProjectItemHtml } from './ProjectItemMarkdownSanitizer';

const parse = (html: string): HTMLElement => {
  const container = document.createElement('div');
  container.innerHTML = html;
  return container;
};

describe('sanitizeProjectItemHtml', () => {
  it.each([
    {
      name: 'script element',
      html: '<script>window.__x = 1</script><p>t</p>',
      selector: 'script',
      expectedCount: 0,
    },
    {
      name: 'onerror handler on an image',
      html: '<img src="https://example.com/a.png" onerror="alert(1)">',
      selector: 'img[onerror]',
      expectedCount: 0,
    },
    {
      name: 'onclick handler on a paragraph',
      html: '<p onclick="alert(1)">t</p>',
      selector: 'p[onclick]',
      expectedCount: 0,
    },
    {
      name: 'javascript link',
      html: '<a href="javascript:alert(1)">x</a>',
      selector: 'a[href]',
      expectedCount: 0,
    },
    {
      name: 'javascript link with control characters',
      html: '<a href="java\tscript:alert(1)">x</a>',
      selector: 'a[href]',
      expectedCount: 0,
    },
    {
      name: 'image from an http source as in V1',
      html: '<img src="http://example.com/a.png">',
      selector: 'img[src]',
      expectedCount: 1,
    },
    {
      name: 'image with a javascript source',
      html: '<img src="javascript:alert(1)">',
      selector: 'img[src]',
      expectedCount: 0,
    },
    {
      name: 'style attribute',
      html: '<div style="background:url(javascript:alert(1))">t</div>',
      selector: '[style]',
      expectedCount: 0,
    },
    {
      name: 'style element',
      html: '<style>body{display:none}</style><p>t</p>',
      selector: 'style',
      expectedCount: 0,
    },
    {
      name: 'http link keeps its href as in V1',
      html: '<a href="http://example.com/a">x</a>',
      selector: 'a[href="http://example.com/a"]',
      expectedCount: 1,
    },
    {
      name: 'https link keeps its href',
      html: '<a href="https://example.com/a">x</a>',
      selector: 'a[href="https://example.com/a"]',
      expectedCount: 1,
    },
    {
      name: 'relative link keeps its href as in V1',
      html: '<a href="/projects/fictional">x</a>',
      selector: 'a[href="/projects/fictional"]',
      expectedCount: 1,
    },
    {
      name: 'in-page link keeps its href as in V1',
      html: '<a href="#fictional-section">x</a>',
      selector: 'a[href="#fictional-section"]',
      expectedCount: 1,
    },
    {
      name: 'data link',
      html: '<a href="data:text/html,fictional">x</a>',
      selector: 'a[href]',
      expectedCount: 0,
    },
    {
      name: 'button element as in V1',
      html: '<button type="button">t</button>',
      selector: 'button',
      expectedCount: 1,
    },
    {
      name: 'details element',
      html: '<details><summary>s</summary>b</details>',
      selector: 'details > summary',
      expectedCount: 1,
    },
  ])('removes or keeps $name', ({ html, selector, expectedCount }) => {
    const sanitized = parse(sanitizeProjectItemHtml(html));
    expect(sanitized.querySelectorAll(selector)).toHaveLength(expectedCount);
  });

  it('forces every kept link to open in a new tab without a referrer', () => {
    const sanitized = parse(
      sanitizeProjectItemHtml('<a href="https://example.com/a">x</a>'),
    );
    const anchor = sanitized.querySelector('a');
    expect(anchor?.getAttribute('target')).toBe('_blank');
    expect(anchor?.getAttribute('rel')).toBe('noopener noreferrer');
  });
});
