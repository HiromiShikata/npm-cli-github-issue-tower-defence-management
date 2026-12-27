/** @vitest-environment jsdom */

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { PullRequestMergeStatus } from '../../../../domain/PullRequestContent';
import type { ScreenData } from '../../../../usecase/screenData';
import { ProjectItemDetailView } from './ProjectItemDetailView';

const makeScreen = (options?: {
  body?: string;
  commentCount?: number;
  agent?: string | null;
  story?: boolean;
  pullRequest?: PullRequestMergeStatus | null;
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
            files: [],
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
        body: `Comment ${index}`,
        createdAt: new Date(0),
      }),
    ),
  },
});

describe('ProjectItemDetailView', () => {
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
    { commentCount: 0, expanded: true },
    { commentCount: 1, expanded: false },
  ])(
    'defaults Description based on whether comments exist',
    ({ commentCount, expanded }) => {
      const markup = renderToStaticMarkup(
        <ProjectItemDetailView
          screen={makeScreen({ commentCount })}
          projectItemId="item"
          foldSettings={{ oldestCount: 2, latestCount: 2 }}
          onSubmit={async () => true}
          notice={null}
        />,
      );

      expect(markup).toContain(`aria-expanded="${expanded}"`);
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

  it('renders adversarial markdown bodies within the linear-time budget', {
    timeout: 60000,
  }, () => {
    const cases = [
      { name: 'repeated image opener', input: '!['.repeat(10000) },
      { name: 'repeated link opener', input: '['.repeat(20000) },
      { name: 'repeated link destination opener', input: '[ ]('.repeat(5000) },
      { name: 'repeated bold delimiter', input: '**'.repeat(10000) },
      { name: 'repeated code delimiter', input: `a${'`'.repeat(19999)}` },
      { name: 'repeated emphasis delimiters', input: '_*'.repeat(10000) },
    ];

    const failures: string[] = [];
    for (const { name, input } of cases) {
      try {
        const startedAt = performance.now();
        const markup = renderToStaticMarkup(
          <ProjectItemDetailView
            screen={makeScreen({ body: input })}
            projectItemId="item"
            foldSettings={{ oldestCount: 2, latestCount: 2 }}
            onSubmit={async () => true}
            notice={null}
          />,
        );
        const elapsedMilliseconds = performance.now() - startedAt;
        const renderedBody = document.createElement('div');
        renderedBody.innerHTML = markup;

        expect(
          elapsedMilliseconds,
          `${name} took ${elapsedMilliseconds.toFixed(1)} ms`,
        ).toBeLessThan(1000);
        expect(renderedBody.textContent).toContain(input);
      } catch (error) {
        failures.push(`${name}: ${error}`);
      }
    }
    expect(failures).toEqual([]);
  });

  it.each([
    {
      name: 'https link',
      body: '[link](https://example.com)',
      expected: { kind: 'link', label: 'link', href: 'https://example.com' },
    },
    {
      name: 'https image',
      body: '![alt](https://example.com/image.png)',
      expected: {
        kind: 'image',
        alt: 'alt',
        src: 'https://example.com/image.png',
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
        screen={makeScreen({ body })}
        projectItemId="item"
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
      name: 'https image source',
      source: 'https://example.com/image.png',
      hasImage: true,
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
});
