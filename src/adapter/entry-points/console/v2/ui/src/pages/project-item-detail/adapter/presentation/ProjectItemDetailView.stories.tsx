import type { Meta, StoryObj } from '@storybook/react-vite';
import { ProjectItemDetailView } from './ProjectItemDetailView';

const item = {
  projectItemId: 'fictional-item',
  kind: 'Issue' as const,
  number: 1,
  title: 'Fictional item',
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
};
const screen = {
  snapshot: { screenUrl: '/', revision: 0, pinnedAt: new Date(0) },
  project: {
    pjcode: 'fictional-project',
    name: 'Fictional Project',
    githubProjectUrl: 'https://github.com/example/project',
  },
  stories: [],
  items: [item],
  rejectedOperationCount: 0,
  itemDetail: {
    projectItemId: item.projectItemId,
    detail: {
      projectItemId: item.projectItemId,
      body: '**Description**',
      updatedAt: new Date(0),
      title: item.title,
      url: 'https://github.com/example/item',
    },
    comments: [],
  },
};
const meta = {
  title: 'Console V2/ProjectItemDetailView',
  component: ProjectItemDetailView,
} satisfies Meta<typeof ProjectItemDetailView>;
export default meta;
export const Default: StoryObj<typeof meta> = {
  args: {
    screen,
    projectItemId: item.projectItemId,
    foldSettings: { oldestCount: 2, latestCount: 2 },
    onSubmit: async () => true,
    notice: null,
    issueOperationsEnabled: true,
  },
};
export const ImageSources: StoryObj<typeof meta> = {
  args: {
    screen: {
      ...screen,
      itemDetail: {
        ...screen.itemDetail,
        detail: {
          ...screen.itemDetail.detail,
          body: `Description with an https image:

![https image](https://example.com/image.png)

Description with a javascript image:

![javascript image](javascript:alert(1))`,
        },
      },
    },
    projectItemId: item.projectItemId,
    foldSettings: { oldestCount: 2, latestCount: 2 },
    onSubmit: async () => true,
    notice: null,
    issueOperationsEnabled: true,
  },
};

export const DiffBlocks: StoryObj<typeof meta> = {
  args: {
    screen: {
      ...screen,
      itemDetail: {
        ...screen.itemDetail,
        comments: [
          {
            commentId: 'fictional-comment',
            projectItemId: item.projectItemId,
            author: 'fictional-author',
            body: [
              '- Sample item with an indented diff inside the list item',
              '  ```diff',
              '  -sample removed line one',
              '  -sample removed line two',
              '  +sample added line one',
              '   sample unchanged line',
              '  ```',
              '',
              'Top level diff:',
              '',
              '```diff',
              '-sample top level removed line',
              '+sample top level added line',
              ' sample context line',
              '```',
            ].join('\n'),
            createdAt: new Date(0),
          },
        ],
      },
    },
    projectItemId: item.projectItemId,
    foldSettings: { oldestCount: 2, latestCount: 2 },
    onSubmit: async () => true,
    notice: null,
    issueOperationsEnabled: true,
  },
};
