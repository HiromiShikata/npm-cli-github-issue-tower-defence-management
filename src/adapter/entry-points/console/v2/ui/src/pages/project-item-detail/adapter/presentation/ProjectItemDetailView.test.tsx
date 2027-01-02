/** @vitest-environment jsdom */

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type {
  ChangedFile,
  PullRequestMergeStatus,
} from '../../../../domain/PullRequestContent';
import type { ScreenData } from '../../../../usecase/screenData';
import type { ProjectItemDetailSubmitAction } from '../../domain/projectItemDetailSubmitNotice';
import { ProjectItemDetailView } from './ProjectItemDetailView';

const makeScreen = (options?: {
  body?: string;
  commentCount?: number;
  commentBodies?: string[];
  agent?: string | null;
  story?: boolean;
  pullRequest?: PullRequestMergeStatus | null;
  files?: ChangedFile[];
  repositoryNameWithOwner?: string;
}): ScreenData => ({
  snapshot: { screenUrl: '/', revision: 1, pinnedAt: new Date(0) },
  project: {
    pjcode: 'project',
    name: 'Project',
    githubProjectUrl: 'https://github.com/example/project',
  },
  stories: options?.story
    ? [
        {
          storyOptionId: 'story',
          name: 'Story name',
          color: 'BLUE',
          description: 'Story description',
          order: 0,
        },
      ]
    : [],
  rejectedOperationCount: 0,
  items: [
    {
      projectItemId: 'item',
      ...(options?.repositoryNameWithOwner === undefined
        ? {}
        : { repositoryNameWithOwner: options.repositoryNameWithOwner }),
      kind: options?.pullRequest ? 'PullRequest' : 'Issue',
      number: 1,
      title: 'Item',
      status: 'Todo by human',
      storyOptionId: options?.story ? 'story' : null,
      agent: options?.agent ?? null,
      nextActionDate: null,
      nextActionHour: null,
      updatedAt: new Date(0),
      isClosed: false,
      assigneeLogins: [],
      dependedIssueUrls: [],
      statusLabelTargetStatus: null,
      hasStatusLabelMismatch: false,
    },
  ],
  itemDetail: {
    projectItemId: 'item',
    detail: {
      projectItemId: 'item',
      body: options?.body ?? 'Description body',
      updatedAt: new Date(0),
      title: 'Item',
      url: 'https://github.com/example/item',
      pullRequest: options?.pullRequest
        ? {
            mergeStatus: options.pullRequest,
            files: options.files ?? [],
            commits: [],
          }
        : null,
    },
    comments: Array.from(
      { length: options?.commentCount ?? 0 },
      (_, index) => ({
        commentId: `comment-${index}`,
        projectItemId: 'item',
        author: 'owner',
        body: options?.commentBodies?.[index] ?? `Comment ${index}`,
        createdAt: new Date(0),
      }),
    ),
  },
});

describe('ProjectItemDetailView', () => {
  it.each([
    {
      name: 'emphasis containing an underscore',
      body: '*_*',
      paragraphText: '_',
      emphasis: ['_'],
    },
    {
      name: 'triple emphasis and strong delimiters',
      body: '***x***',
      paragraphText: 'x',
      emphasis: ['', ''],
      strong: ['x'],
    },
    {
      name: 'unclosed strong followed by emphasis',
      body: '**a*',
      paragraphText: 'a',
      emphasis: ['', 'a'],
    },
    {
      name: 'strong containing an underscore delimiter',
      body: '__a_b__',
      paragraphText: 'ab__',
      emphasis: ['', 'a'],
    },
    {
      name: 'underscore inside a word',
      body: 'a_b_c',
      paragraphText: 'abc',
      emphasis: ['b'],
    },
    {
      name: 'adjacent code spans',
      body: '`a``b`',
      paragraphText: 'ab',
      code: ['a', 'b'],
    },
    {
      name: 'link label containing an opening bracket',
      body: '[a [b](https://example.com)',
      paragraphText: 'a [b',
      links: [{ text: 'a [b', href: 'https://example.com' }],
    },
    {
      name: 'two https images from another host, shown as links',
      body: '![a](https://example.com/a.png) and ![b](https://example.com/b.png)',
      paragraphText: 'a and b',
      images: [],
      links: [
        { text: 'a', href: 'https://example.com/a.png' },
        { text: 'b', href: 'https://example.com/b.png' },
      ],
    },
    {
      name: 'adjacent links',
      body: '[a](https://example.com)[b](mailto:user@example.com)',
      paragraphText: 'ab',
      links: [
        { text: 'a', href: 'https://example.com' },
        { text: 'b', href: 'mailto:user@example.com' },
      ],
    },
    {
      name: 'mixed inline markdown',
      body: '*a* **b** `c`',
      paragraphText: 'a b c',
      emphasis: ['a'],
      strong: ['b'],
      code: ['c'],
    },
    {
      name: 'link target stops at the first closing parenthesis',
      body: '[x](https://example.com/a)b)',
      paragraphText: 'xb)',
      links: [{ text: 'x', href: 'https://example.com/a' }],
    },
  ])(
    'pins current inline markdown rendering for $name',
    ({
      body,
      paragraphText,
      emphasis = [],
      strong = [],
      code = [],
      links = [],
      images = [],
    }) => {
      const markup = renderToStaticMarkup(
        <ProjectItemDetailView
          screen={makeScreen({ body })}
          projectItemId="item"
          issueOperationsEnabled={true}
          foldSettings={{ oldestCount: 2, latestCount: 2 }}
          onSubmit={async () => true}
          notice={null}
        />,
      );
      const renderedBody = document.createElement('div');
      renderedBody.innerHTML = markup;
      const markdown = renderedBody.querySelector('.console-markdown');
      expect(markdown?.querySelector('p')?.textContent).toBe(paragraphText);
      expect(markdown?.querySelectorAll('em')).toHaveLength(emphasis.length);
      expect(markdown?.querySelectorAll('strong')).toHaveLength(strong.length);
      expect(markdown?.querySelectorAll('code')).toHaveLength(code.length);
      expect(markdown?.querySelectorAll('a')).toHaveLength(links.length);
      expect(markdown?.querySelectorAll('img')).toHaveLength(images.length);
      expect(
        Array.from(markdown?.querySelectorAll('em') ?? []).map(
          (element) => element.textContent,
        ),
      ).toEqual(emphasis);
      expect(
        Array.from(markdown?.querySelectorAll('strong') ?? []).map(
          (element) => element.textContent,
        ),
      ).toEqual(strong);
      expect(
        Array.from(markdown?.querySelectorAll('code') ?? []).map(
          (element) => element.textContent,
        ),
      ).toEqual(code);
      expect(
        Array.from(markdown?.querySelectorAll('a') ?? []).map((element) => ({
          text: element.textContent,
          href: element.getAttribute('href'),
        })),
      ).toEqual(links);
      expect(
        Array.from(markdown?.querySelectorAll('img') ?? []).map((element) => ({
          alt: element.getAttribute('alt'),
          src: element.getAttribute('src'),
        })),
      ).toEqual(images);
    },
  );

  it.each([
    { date: '2026-13-45', shouldSubmit: false },
    { date: '2026-02-30', shouldSubmit: false },
    { date: 'not-a-date', shouldSubmit: false },
    { date: '2026-12-30', shouldSubmit: true },
  ])(
    'validates the Next Action Date before saving: $date',
    async ({ date, shouldSubmit }) => {
      const onSubmit = vi.fn(async () => true);
      const container = document.createElement('div');
      document.body.append(container);
      const root = createRoot(container);

      await act(async () => {
        root.render(
          <ProjectItemDetailView
            screen={makeScreen()}
            projectItemId="item"
            issueOperationsEnabled={true}
            foldSettings={{ oldestCount: 2, latestCount: 2 }}
            onSubmit={onSubmit}
            notice={null}
          />,
        );
      });
      await act(async () => {
        container
          .querySelector<HTMLButtonElement>(
            '[aria-label="Reactivation Trigger"]',
          )
          ?.click();
      });
      const dateField = container.querySelector<HTMLInputElement>(
        '[aria-label="Next Action Date"]',
      );
      expect(dateField).not.toBeNull();
      await act(async () => {
        if (dateField) {
          const valueSetter = Object.getOwnPropertyDescriptor(
            HTMLInputElement.prototype,
            'value',
          )?.set;
          valueSetter?.call(dateField, date);
          dateField.dispatchEvent(new Event('input', { bubbles: true }));
          dateField.dispatchEvent(new Event('change', { bubbles: true }));
        }
      });
      await act(async () => {
        Array.from(container.querySelectorAll('button'))
          .find((button) => button.textContent === 'Save')
          ?.click();
        await new Promise((resolve) => setTimeout(resolve, 10));
      });

      expect(onSubmit).toHaveBeenCalledTimes(shouldSubmit ? 1 : 0);
      if (!shouldSubmit) {
        expect(container.querySelector('[role="status"]')?.textContent).toBe(
          'Invalid Next Action Date',
        );
      }
      root.unmount();
      container.remove();
    },
  );

  it.each([
    { commentCount: 0, expanded: true, arrow: '▾' },
    { commentCount: 1, expanded: false, arrow: '▸' },
  ])(
    'defaults Description based on whether comments exist, and its arrow shows the same state',
    ({ commentCount, expanded, arrow }) => {
      const markup = renderToStaticMarkup(
        <ProjectItemDetailView
          screen={makeScreen({ commentCount })}
          projectItemId="item"
          issueOperationsEnabled={true}
          foldSettings={{ oldestCount: 2, latestCount: 2 }}
          onSubmit={async () => true}
          notice={null}
        />,
      );

      expect(markup).toContain(`aria-expanded="${expanded}"`);
      expect(markup).toContain(`${arrow} Description`);
      expect(markup.includes('Description body')).toBe(expanded);
    },
  );

  it.each([
    { target: 'https://example.com', rendersLink: true },
    { target: 'HTTPS://example.com', rendersLink: true },
    { target: ' mailto:user@example.com ', rendersLink: true },
    { target: 'javascript:location="//evil.example"', rendersLink: false },
    { target: 'data:text/html,evil', rendersLink: false },
    { target: 'vbscript:msgbox(1)', rendersLink: false },
    { target: '/relative/path', rendersLink: false },
    { target: '//example.com/path', rendersLink: false },
    { target: 'java\nscript:alert(1)', rendersLink: false },
  ])(
    'renders only https and mailto markdown targets as links: $target',
    ({ target, rendersLink }) => {
      const markup = renderToStaticMarkup(
        <ProjectItemDetailView
          screen={makeScreen({ body: `[click](${target})` })}
          projectItemId="item"
          issueOperationsEnabled={true}
          foldSettings={{ oldestCount: 2, latestCount: 2 }}
          onSubmit={async () => true}
          notice={null}
        />,
      );

      expect(markup.includes(`href="${target.trim()}"`)).toBe(rendersLink);
      expect(markup).toContain('click');
    },
  );

  it.each([
    {
      label: 'all header values',
      options: {
        agent: 'developer',
        story: true,
        pullRequest: {
          isConflicted: false,
          mergeableStatus: 'MERGEABLE',
          isPassedAllCiJob: true,
          isCiStateSuccess: true,
          isBranchOutOfDate: false,
          missingRequiredCheckNames: [],
        } satisfies PullRequestMergeStatus,
      },
      expected: ['developer', 'Story name', 'CI passing', 'No conflict'],
    },
    {
      label: 'no optional values',
      options: {},
      expected: [],
    },
  ])('matches V1 header chips for $label', ({ options, expected }) => {
    const markup = renderToStaticMarkup(
      <ProjectItemDetailView
        screen={makeScreen(options)}
        projectItemId="item"
        issueOperationsEnabled={true}
        foldSettings={{ oldestCount: 2, latestCount: 2 }}
        onSubmit={async () => true}
        notice={null}
      />,
    );

    for (const chip of expected) expect(markup).toContain(chip);
    if (expected.length === 0) {
      expect(markup).not.toContain('developer');
      expect(markup).not.toContain('Story name');
      expect(markup).not.toContain('CI passing');
      expect(markup).not.toContain('No conflict');
    }
  });

  it('mounts the changed-file diff with a line comment control on each commentable line', () => {
    const markup = renderToStaticMarkup(
      <ProjectItemDetailView
        screen={makeScreen({
          pullRequest: {
            isConflicted: false,
            mergeableStatus: 'MERGEABLE',
            isPassedAllCiJob: true,
            isCiStateSuccess: true,
            isBranchOutOfDate: false,
            missingRequiredCheckNames: [],
          } satisfies PullRequestMergeStatus,
          files: [
            {
              path: 'src/a.ts',
              additions: 1,
              deletions: 1,
              status: 'modified',
              rawUrl: null,
              patch: '@@ -1 +1 @@\n-a\n+b',
            },
          ],
        })}
        projectItemId="item"
        issueOperationsEnabled={true}
        foldSettings={{ oldestCount: 2, latestCount: 2 }}
        onSubmit={async () => true}
        notice={null}
      />,
    );

    expect(markup).toContain('console-file-diff-table');
    expect(markup).toContain('aria-label="Comment on line 1 (LEFT)"');
    expect(markup).toContain('aria-label="Comment on line 1 (RIGHT)"');
  });

  it('renders adversarial markdown bodies within the linear-time budget', () => {
    const size = 2500;
    const cases = [
      {
        name: 'repeated image opener',
        makeInput: (length: number) =>
          '!['.repeat(Math.ceil(length / 2)).slice(0, length),
      },
      {
        name: 'repeated link opener',
        makeInput: (length: number) => '['.repeat(length),
      },
      {
        name: 'repeated link destination opener',
        makeInput: (length: number) =>
          '[ ]('.repeat(Math.ceil(length / 4)).slice(0, length),
      },
      {
        name: 'repeated bold delimiter',
        makeInput: (length: number) =>
          '**'.repeat(Math.ceil(length / 2)).slice(0, length),
      },
      {
        name: 'repeated code delimiter',
        makeInput: (length: number) => `a${'`'.repeat(length - 1)}`,
      },
      {
        name: 'repeated emphasis delimiters',
        makeInput: (length: number) =>
          '_*'.repeat(Math.ceil(length / 2)).slice(0, length),
      },
    ];

    const failures: string[] = [];
    for (const { name, makeInput } of cases) {
      try {
        const renderMinimum = (input: string) => {
          let minimumMilliseconds = Number.POSITIVE_INFINITY;
          let markup = '';
          for (let run = 0; run < 5; run += 1) {
            const startedAt = performance.now();
            markup = renderToStaticMarkup(
              <ProjectItemDetailView
                screen={makeScreen({ body: input })}
                projectItemId="item"
                issueOperationsEnabled={true}
                foldSettings={{ oldestCount: 2, latestCount: 2 }}
                onSubmit={async () => true}
                notice={null}
              />,
            );
            minimumMilliseconds = Math.min(
              minimumMilliseconds,
              performance.now() - startedAt,
            );
          }
          return { markup, minimumMilliseconds };
        };

        const n = renderMinimum(makeInput(size));
        const fourN = renderMinimum(makeInput(size * 4));
        const renderedBody = document.createElement('div');
        renderedBody.innerHTML = fourN.markup;

        expect(
          fourN.minimumMilliseconds,
          `${name}: 4N=${fourN.minimumMilliseconds.toFixed(1)} ms, N=${n.minimumMilliseconds.toFixed(1)} ms`,
        ).toBeLessThan(5000);
        expect(
          fourN.minimumMilliseconds,
          `${name}: 4N=${fourN.minimumMilliseconds.toFixed(1)} ms, N=${n.minimumMilliseconds.toFixed(1)} ms`,
        ).toBeLessThan(8 * n.minimumMilliseconds + 200);
        expect(
          renderedBody.textContent?.length ?? 0,
          `${name} rendered no text`,
        ).toBeGreaterThan(0);
      } catch (error) {
        failures.push(`${name}: ${error}`);
      }
    }
    expect(failures).toEqual([]);
  }, 60000);

  it.each([
    {
      name: 'https link',
      body: '[link](https://example.com)',
      expected: { kind: 'link', label: 'link', href: 'https://example.com' },
    },
    {
      name: 'https image from another host',
      body: '![alt](https://example.com/image.png)',
      expected: {
        kind: 'link',
        label: 'alt',
        href: 'https://example.com/image.png',
      },
    },
    {
      name: 'https image from an allowed host, served by the console',
      body: '![alt](https://user-images.githubusercontent.com/1/a.png)',
      expected: {
        kind: 'image',
        alt: 'alt',
        src: '/v2/api/img?url=https%3A%2F%2Fuser-images.githubusercontent.com%2F1%2Fa.png&itemUrl=https%3A%2F%2Fgithub.com%2Fexample%2Frepo%2Fissues%2F1',
      },
    },
    {
      name: 'bold',
      body: '**bold**',
      expected: { html: '<strong>bold</strong>' },
    },
    { name: 'italic', body: '*italic*', expected: { html: '<em>italic</em>' } },
    {
      name: 'underscore italic',
      body: '_italic_',
      expected: { html: '<em>italic</em>' },
    },
    {
      name: 'underscore bold',
      body: '__bold__',
      expected: { html: '<strong>bold</strong>' },
    },
    { name: 'code', body: '`code`', expected: { html: '<code>code</code>' } },
    {
      name: 'mailto link',
      body: '[mail](mailto:user@example.com)',
      expected: {
        kind: 'link',
        label: 'mail',
        href: 'mailto:user@example.com',
      },
    },
    {
      name: 'plain text',
      body: 'plain text',
      expected: { html: 'plain text' },
    },
    {
      name: 'unsupported scheme link label',
      body: '[label](javascript:alert(1))',
      expected: { html: 'label', noLinkLabel: 'label' },
    },
    {
      name: 'heading',
      body: '# Heading',
      expected: { html: '<h1>Heading</h1>' },
    },
    {
      name: 'table cell inline markup',
      body: '| **Cell** |\n| --- |\n| *value* |',
      expected: { html: '<em>value</em>' },
    },
  ])('keeps ordinary markdown output for $name', ({ body, expected }) => {
    const markup = renderToStaticMarkup(
      <ProjectItemDetailView
        screen={makeScreen({ body, repositoryNameWithOwner: 'example/repo' })}
        projectItemId="item"
        issueOperationsEnabled={true}
        foldSettings={{ oldestCount: 2, latestCount: 2 }}
        onSubmit={async () => true}
        notice={null}
      />,
    );

    const renderedBody = document.createElement('div');
    renderedBody.innerHTML = markup;
    if ('html' in expected) expect(markup).toContain(expected.html);
    if ('kind' in expected && expected.kind === 'link') {
      const link = Array.from(renderedBody.querySelectorAll('a')).find(
        (element) => element.textContent === expected.label,
      );
      expect(link?.getAttribute('href')).toBe(expected.href);
      expect(link?.getAttribute('target')).toBe('_blank');
      expect(link?.getAttribute('rel')).toBe('noreferrer');
    }
    if ('kind' in expected && expected.kind === 'image') {
      const image = renderedBody.querySelector('img');
      expect(image?.getAttribute('src')).toBe(expected.src);
      expect(image?.getAttribute('alt')).toBe(expected.alt);
    }
    if ('noLinkLabel' in expected) {
      expect(
        Array.from(renderedBody.querySelectorAll('a')).some(
          (element) => element.textContent === expected.noLinkLabel,
        ),
      ).toBe(false);
    }
  });

  it.each([
    {
      name: 'https image source from another host',
      source: 'https://example.com/image.png',
      hasImage: false,
    },
    {
      name: 'javascript image source',
      source: 'javascript:alert(1)',
      hasImage: false,
    },
    {
      name: 'data image source',
      source: 'data:image/png;base64,evil',
      hasImage: false,
    },
    {
      name: 'http image source',
      source: 'http://example.com/image.png',
      hasImage: false,
    },
    {
      name: 'obfuscated javascript image source',
      source: 'java\tscript:alert(1)',
      hasImage: false,
    },
  ])(
    'renders only https image sources as images: $name',
    ({ source, hasImage }) => {
      const markup = renderToStaticMarkup(
        <ProjectItemDetailView
          screen={makeScreen({ body: `![alt](${source})` })}
          projectItemId="item"
          issueOperationsEnabled={true}
          foldSettings={{ oldestCount: 2, latestCount: 2 }}
          onSubmit={async () => true}
          notice={null}
        />,
      );
      const renderedBody = document.createElement('div');
      renderedBody.innerHTML = markup;

      expect(renderedBody.querySelector('img') !== null).toBe(hasImage);
      if (hasImage) {
        expect(renderedBody.querySelector('img')?.getAttribute('alt')).toBe(
          'alt',
        );
        expect(renderedBody.querySelector('img')?.getAttribute('src')).toBe(
          source,
        );
      } else {
        expect(renderedBody.textContent).toContain('alt');
      }
    },
  );

  it('colours removed and added lines of a diff block, also when it is indented in a list item', () => {
    const body = [
      '- sample item',
      '  ```diff',
      '  -old value',
      '  +new value',
      '   unchanged value',
      '  ```',
      '- next item',
      '',
      '```diff',
      '-top level removed',
      '+top level added',
      '```',
    ].join('\n');
    const markup = renderToStaticMarkup(
      <ProjectItemDetailView
        screen={makeScreen({ body })}
        projectItemId="item"
        issueOperationsEnabled={true}
        foldSettings={{ oldestCount: 2, latestCount: 2 }}
        onSubmit={async () => true}
        notice={null}
      />,
    );
    const container = document.createElement('div');
    container.innerHTML = markup;
    const code = container.querySelector('li pre > code.language-diff');
    expect(code?.textContent).toBe('-old value\n+new value\n unchanged value');
    expect(
      code?.querySelectorAll('.console-markdown-diff-line-removed'),
    ).toHaveLength(1);
    expect(
      code?.querySelectorAll('.console-markdown-diff-line-added'),
    ).toHaveLength(1);
    expect(code?.parentElement?.className).toBe('console-markdown-diff-block');
    expect(
      container.querySelectorAll('pre.console-markdown-diff-block'),
    ).toHaveLength(2);
    expect(container.textContent).toContain('-top level removed');
    expect(container.textContent).toContain('next item');
  });
});

describe('ProjectItemDetailView editing affordances', () => {
  const renderView = (
    screen: ScreenData,
    onSubmit: ReturnType<
      typeof vi.fn<(action: ProjectItemDetailSubmitAction) => Promise<boolean>>
    >,
    issueOperationsEnabled = true,
  ) => {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    act(() => {
      root.render(
        <ProjectItemDetailView
          screen={screen}
          projectItemId="item"
          foldSettings={{ oldestCount: 2, latestCount: 2 }}
          onSubmit={onSubmit}
          notice={null}
          issueOperationsEnabled={issueOperationsEnabled}
        />,
      );
    });
    return { container, root };
  };
  const setValue = (
    element: HTMLInputElement | HTMLTextAreaElement,
    value: string,
  ) => {
    const prototype =
      element instanceof HTMLInputElement
        ? HTMLInputElement.prototype
        : HTMLTextAreaElement.prototype;
    Object.getOwnPropertyDescriptor(prototype, 'value')?.set?.call(
      element,
      value,
    );
    element.dispatchEvent(new Event('input', { bubbles: true }));
    element.dispatchEvent(new Event('change', { bubbles: true }));
  };

  it.each([
    {
      name: 'tilde fence',
      body: '~~~\ninside fence\n~~~',
      expected: '<p>~<del>\ninside fence\n</del>~</p>',
    },
    {
      name: 'indented backtick fence',
      body: '  ```\ninside fence\n  ```',
      expected:
        '<p>  ``<button class="console-inline-code-copy-trigger" type="button"><code>\ninside fence\n  </code></button><button class="console-inline-code-copy-trigger" type="button"><code></code></button></p>',
    },
    {
      name: 'parenthesized ordered list marker',
      body: '1) first\n1) second',
      expected: '<p>1) first<br>1) second</p>',
    },
  ])(
    'keeps $name in the origin markdown paragraph form when the write flag is off',
    ({ body, expected }) => {
      const markup = renderToStaticMarkup(
        <ProjectItemDetailView
          screen={makeScreen({ body })}
          projectItemId="item"
          issueOperationsEnabled={false}
          foldSettings={{ oldestCount: 2, latestCount: 2 }}
          onSubmit={async () => true}
          notice={null}
        />,
      );
      const rendered = document.createElement('div');
      rendered.innerHTML = markup;
      const markdown = rendered.querySelector('.console-markdown');
      expect(markdown?.querySelector('pre')).toBeNull();
      expect(markdown?.querySelector('ol')).toBeNull();
      expect(markdown?.innerHTML).toBe(expected);
    },
  );

  it('renders a task list checkbox as disabled when the write flag is off', () => {
    const markup = renderToStaticMarkup(
      <ProjectItemDetailView
        screen={makeScreen({ body: '- [ ] task' })}
        projectItemId="item"
        issueOperationsEnabled={false}
        foldSettings={{ oldestCount: 2, latestCount: 2 }}
        onSubmit={async () => true}
        notice={null}
      />,
    );
    const rendered = document.createElement('div');
    rendered.innerHTML = markup;
    const checkbox = rendered.querySelector<HTMLInputElement>(
      'input[type="checkbox"]',
    );
    expect(checkbox).not.toBeNull();
    expect(checkbox?.disabled).toBe(true);
  });

  it('keeps a blockquote task list in the origin markdown form when the write flag is off', () => {
    const markup = renderToStaticMarkup(
      <ProjectItemDetailView
        screen={makeScreen({ body: '> - [ ] quoted task' })}
        projectItemId="item"
        issueOperationsEnabled={false}
        foldSettings={{ oldestCount: 2, latestCount: 2 }}
        onSubmit={async () => true}
        notice={null}
      />,
    );
    const rendered = document.createElement('div');
    rendered.innerHTML = markup;
    const markdown = rendered.querySelector('.console-markdown');
    expect(markdown?.innerHTML).toBe(
      '<blockquote><ul class="console-markdown-task-list"><li class="console-markdown-task-item"><input disabled="" type="checkbox">quoted task</li></ul></blockquote>',
    );
    expect(
      markdown?.querySelector<HTMLInputElement>('input[type="checkbox"]')
        ?.disabled,
    ).toBe(true);
  });

  it('keeps a folded comment task list in the origin markdown form when the write flag is off', () => {
    const markup = renderToStaticMarkup(
      <ProjectItemDetailView
        screen={makeScreen({
          commentCount: 3,
          commentBodies: ['Comment 0', '- [ ] folded task', 'Comment 2'],
        })}
        projectItemId="item"
        issueOperationsEnabled={false}
        foldSettings={{ oldestCount: 1, latestCount: 1 }}
        onSubmit={async () => true}
        notice={null}
      />,
    );
    const rendered = document.createElement('div');
    rendered.innerHTML = markup;
    const foldedCommentList = rendered.querySelector(
      'article.console-comment.hidden ul',
    );
    expect(foldedCommentList?.innerHTML).toBe(
      '<li class="console-markdown-task-item"><input disabled="" type="checkbox">folded task</li>',
    );
    expect(
      foldedCommentList?.querySelector<HTMLInputElement>(
        'input[type="checkbox"]',
      )?.disabled,
    ).toBe(true);
  });

  it('toggles a body checkbox, shows it at once and saves the whole body', async () => {
    const onSubmit = vi.fn<
      (action: ProjectItemDetailSubmitAction) => Promise<boolean>
    >(() => new Promise<boolean>(() => undefined));
    const { container, root } = renderView(
      makeScreen({ body: '- [ ] first\n- [ ] second' }),
      onSubmit,
    );
    const checkboxes = Array.from(
      container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'),
    );
    expect(checkboxes).toHaveLength(2);
    await act(async () => {
      checkboxes[1]?.click();
    });
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit.mock.calls[0]?.[0]).toEqual({
      type: 'UpdateIssueBody',
      body: '- [ ] first\n- [x] second',
      previousBody: '- [ ] first\n- [ ] second',
    });
    const shown = Array.from(
      container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'),
    ).map((checkbox) => checkbox.checked);
    expect(shown).toEqual([false, true]);
    root.unmount();
    container.remove();
  });

  it('builds each toggle on the body left by the previous toggle', async () => {
    const onSubmit = vi.fn<
      (action: ProjectItemDetailSubmitAction) => Promise<boolean>
    >(() => new Promise<boolean>(() => undefined));
    const { container, root } = renderView(
      makeScreen({ body: '- [ ] a\n- [ ] b\n- [x] c' }),
      onSubmit,
    );
    const checkboxes = () =>
      Array.from(
        container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'),
      );
    await act(async () => {
      checkboxes()[0]?.click();
    });
    await act(async () => {
      checkboxes()[1]?.click();
    });
    expect(onSubmit.mock.calls.map((call) => call[0])).toEqual([
      {
        type: 'UpdateIssueBody',
        body: '- [x] a\n- [ ] b\n- [x] c',
        previousBody: '- [ ] a\n- [ ] b\n- [x] c',
      },
      {
        type: 'UpdateIssueBody',
        body: '- [x] a\n- [x] b\n- [x] c',
        previousBody: '- [x] a\n- [ ] b\n- [x] c',
      },
    ]);
    root.unmount();
    container.remove();
  });

  it('does not render a checkbox inside a code block, and counts only the real ones', async () => {
    const onSubmit = vi.fn<
      (action: ProjectItemDetailSubmitAction) => Promise<boolean>
    >(() => new Promise<boolean>(() => undefined));
    const body = [
      '```',
      '- [ ] inside a code block',
      '```',
      '- [ ] nested parent',
      '  - [ ] nested child',
    ].join('\n');
    const { container, root } = renderView(makeScreen({ body }), onSubmit);
    const checkboxes = Array.from(
      container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'),
    );
    expect(checkboxes).toHaveLength(2);
    expect(container.querySelector('pre')?.textContent).toBe(
      '- [ ] inside a code block',
    );
    await act(async () => {
      checkboxes[1]?.click();
    });
    expect(onSubmit.mock.calls[0]?.[0]).toEqual({
      type: 'UpdateIssueBody',
      body: [
        '```',
        '- [ ] inside a code block',
        '```',
        '- [ ] nested parent',
        '  - [x] nested child',
      ].join('\n'),
      previousBody: body,
    });
    root.unmount();
    container.remove();
  });

  it('toggles a checkbox of a comment and saves that comment body', async () => {
    const onSubmit = vi.fn<
      (action: ProjectItemDetailSubmitAction) => Promise<boolean>
    >(() => new Promise<boolean>(() => undefined));
    const base = makeScreen();
    const screen: ScreenData = {
      ...base,
      itemDetail: base.itemDetail
        ? {
            ...base.itemDetail,
            comments: [
              {
                commentId: 'comment-0',
                projectItemId: 'item',
                author: 'owner',
                body: 'Plain comment',
                createdAt: new Date(0),
              },
              {
                commentId: 'comment-1',
                projectItemId: 'item',
                author: 'owner',
                body: '* [ ] comment task',
                createdAt: new Date(0),
              },
            ],
          }
        : base.itemDetail,
    };
    const { container, root } = renderView(screen, onSubmit);
    const toggles = Array.from(
      container.querySelectorAll<HTMLInputElement>(
        'article.console-comment input[type="checkbox"]',
      ),
    );
    expect(toggles).toHaveLength(1);
    await act(async () => {
      toggles[0]?.click();
    });
    expect(onSubmit.mock.calls[0]?.[0]).toEqual({
      type: 'UpdateIssueCommentBody',
      commentId: 'comment-1',
      body: '* [x] comment task',
      previousBody: '* [ ] comment task',
    });
    root.unmount();
    container.remove();
  });

  it('has no free-text body or comment editor', () => {
    const { container, root } = renderView(
      makeScreen({ body: '- [ ] task', commentCount: 1 }),
      vi.fn<(action: ProjectItemDetailSubmitAction) => Promise<boolean>>(
        async () => true,
      ),
    );
    expect(
      container.querySelector('textarea[aria-label="Edit markdown"]'),
    ).toBeNull();
    expect(
      Array.from(container.querySelectorAll('button')).some((button) =>
        /Edit (body|comment)/.test(button.textContent ?? ''),
      ),
    ).toBe(false);
    root.unmount();
    container.remove();
  });

  it('saves an edited title as a rename action', async () => {
    const onSubmit = vi.fn<
      (action: ProjectItemDetailSubmitAction) => Promise<boolean>
    >(async () => true);
    const { container, root } = renderView(makeScreen(), onSubmit);
    container
      .querySelector<HTMLButtonElement>('[aria-label="Edit title"]')
      ?.click();
    const input = container.querySelector<HTMLInputElement>(
      'input[aria-label="Edit title"]',
    );
    expect(input).not.toBeNull();
    await act(async () => {
      setValue(input as HTMLInputElement, 'Renamed item');
      input?.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
      );
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit.mock.calls[0]?.[0]).toEqual({
      type: 'RenameIssue',
      newTitle: 'Renamed item',
      previousTitle: 'Item',
    });
    root.unmount();
    container.remove();
  });

  it.each([
    {
      name: 'the write flag is on',
      issueOperationsEnabled: true,
      bodyCheckboxCount: 2,
      commentCheckboxCount: 1,
      titleEditorCount: 1,
    },
    {
      name: 'the write flag is off',
      issueOperationsEnabled: false,
      bodyCheckboxCount: 2,
      commentCheckboxCount: 1,
      titleEditorCount: 0,
    },
  ])(
    'renders title edit control only when $name and keeps checkboxes visible',
    async ({
      issueOperationsEnabled,
      bodyCheckboxCount,
      commentCheckboxCount,
      titleEditorCount,
    }) => {
      const onSubmit = vi.fn<
        (action: ProjectItemDetailSubmitAction) => Promise<boolean>
      >(async () => true);

      const bodyView = renderView(
        makeScreen({ body: '- [ ] task\n- [x] completed task' }),
        onSubmit,
        issueOperationsEnabled,
      );
      const bodyCheckboxes = Array.from(
        bodyView.container.querySelectorAll<HTMLInputElement>(
          'input[type="checkbox"]',
        ),
      );
      expect(bodyCheckboxes).toHaveLength(bodyCheckboxCount);
      if (!issueOperationsEnabled) {
        expect(bodyCheckboxes.map((checkbox) => checkbox.disabled)).toEqual([
          true,
          true,
        ]);
        expect(bodyCheckboxes.map((checkbox) => checkbox.checked)).toEqual([
          false,
          true,
        ]);
        await act(async () => bodyCheckboxes[0]?.click());
        expect(onSubmit).not.toHaveBeenCalled();
      }
      act(() => bodyView.root.unmount());
      bodyView.container.remove();

      const commentBase = makeScreen({ commentCount: 1 });
      if (!commentBase.itemDetail) throw new Error('missing item detail');
      const commentScreen: ScreenData = {
        ...commentBase,
        itemDetail: {
          ...commentBase.itemDetail,
          comments: commentBase.itemDetail.comments.map((comment) => ({
            ...comment,
            body: '- [x] comment task',
          })),
        },
      };
      const commentView = renderView(
        commentScreen,
        onSubmit,
        issueOperationsEnabled,
      );
      const commentCheckboxes = Array.from(
        commentView.container.querySelectorAll<HTMLInputElement>(
          'article.console-comment input[type="checkbox"]',
        ),
      );
      expect(commentCheckboxes).toHaveLength(commentCheckboxCount);
      if (!issueOperationsEnabled) {
        expect(commentCheckboxes.map((checkbox) => checkbox.disabled)).toEqual([
          true,
        ]);
        expect(commentCheckboxes.map((checkbox) => checkbox.checked)).toEqual([
          true,
        ]);
        await act(async () => commentCheckboxes[0]?.click());
        expect(onSubmit).not.toHaveBeenCalled();
      }
      expect(
        commentView.container.querySelectorAll('[aria-label="Edit title"]'),
      ).toHaveLength(titleEditorCount);
      act(() => commentView.root.unmount());
      commentView.container.remove();

      expect(onSubmit).not.toHaveBeenCalled();
    },
  );
});
