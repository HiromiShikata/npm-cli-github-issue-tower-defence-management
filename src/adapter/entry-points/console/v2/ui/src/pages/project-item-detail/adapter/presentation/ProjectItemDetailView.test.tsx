import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { ScreenData } from '../../../../usecase/screenData';
import { ProjectItemDetailView } from './ProjectItemDetailView';

const makeScreen = (commentCount: number): ScreenData => ({
  snapshot: { screenUrl: '/', revision: 1, pinnedAt: new Date(0) },
  project: {
    pjcode: 'project',
    name: 'Project',
    githubProjectUrl: 'https://github.com/example/project',
  },
  stories: [],
  rejectedOperationCount: 0,
  items: [
    {
      projectItemId: 'item',
      kind: 'Issue',
      number: 1,
      title: 'Item',
      status: 'Todo by human',
      storyOptionId: null,
      agent: null,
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
      body: 'Description body',
      updatedAt: new Date(0),
      title: 'Item',
      url: 'https://github.com/example/item',
    },
    comments: Array.from({ length: commentCount }, (_, index) => ({
      commentId: `comment-${index}`,
      projectItemId: 'item',
      author: 'owner',
      body: `Comment ${index}`,
      createdAt: new Date(0),
    })),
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
          screen={makeScreen(commentCount)}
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
});
