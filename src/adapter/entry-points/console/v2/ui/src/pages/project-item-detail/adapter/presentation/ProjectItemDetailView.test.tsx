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
});
