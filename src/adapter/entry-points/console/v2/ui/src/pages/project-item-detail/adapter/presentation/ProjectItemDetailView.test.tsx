import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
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
