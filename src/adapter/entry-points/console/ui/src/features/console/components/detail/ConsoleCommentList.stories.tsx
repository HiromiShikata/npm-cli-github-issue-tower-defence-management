import type { Meta, StoryObj } from '@storybook/react-vite';
import { consoleCommentsFixture } from '../../testing/fixtures';
import { ConsoleCommentList } from './ConsoleCommentList';

const meta: Meta<typeof ConsoleCommentList> = {
  title: 'Console/ConsoleCommentList',
  component: ConsoleCommentList,
  args: { now: Date.parse('2026-06-19T12:00:00.000Z') },
};

export default meta;

type Story = StoryObj<typeof ConsoleCommentList>;

export const WithComments: Story = {
  args: { comments: consoleCommentsFixture, isLoading: false, error: null },
};

export const Loading: Story = {
  args: { comments: [], isLoading: true, error: null },
};

export const Empty: Story = {
  args: { comments: [], isLoading: false, error: null },
};

export const NotLoaded: Story = {
  args: {
    comments: [],
    isLoading: false,
    error: 'API rate limit already exceeded',
  },
};

export const WithMultilineComment: Story = {
  args: {
    comments: [
      {
        id: 1,
        author: 'HiromiShikata',
        body: 'First summary line.\n\n## Details\n\nSecond paragraph with more context about the decision that was made here.\n\nThird paragraph explaining the rationale.',
        createdAt: '2026-06-17T09:03:27.000Z',
      },
    ],
    isLoading: false,
    error: null,
  },
};

export const WithCreateWorkflowIssueAction: Story = {
  args: {
    comments: consoleCommentsFixture,
    isLoading: false,
    error: null,
    issueUrl:
      'https://github.com/HiromiShikata/npm-cli-github-issue-tower-defence-management/issues/720',
    issueTitle: 'Example issue title from the source task',
    onCreateIssueFromComment: {
      onSubmitProject: async () => {},
      onSubmitWorkflow: async () => {},
    },
  },
};

export const WithImageComment: Story = {
  args: {
    comments: [
      {
        id: 1,
        author: 'HiromiShikata',
        body: 'Screenshot attached:\n![Image](https://github.com/user-attachments/assets/1f363cda-b9e6-4e59-b3d6-6343a7fa4554)',
        createdAt: '2026-09-06T12:00:00.000Z',
      },
    ],
    isLoading: false,
    error: null,
    buildImageProxyUrl: (src: string) =>
      `/api/img?url=${encodeURIComponent(src)}`,
  },
};

const buildManyComments = (count: number) =>
  Array.from({ length: count }, (_, index) => ({
    id: index + 1,
    author: index % 2 === 0 ? 'HiromiShikata' : 'agent',
    body: `Comment ${index + 1} first line\nComment ${index + 1} detail`,
    createdAt: new Date(Date.UTC(2026, 5, 1, index)).toISOString(),
  }));

export const FoldedWithOldestAndLatest: Story = {
  args: {
    comments: buildManyComments(12),
    isLoading: false,
    error: null,
    oldestCount: 2,
    latestCount: 2,
  },
};

export const FoldedWithOneOldestAndThreeLatest: Story = {
  args: {
    comments: buildManyComments(8),
    isLoading: false,
    error: null,
    oldestCount: 1,
    latestCount: 3,
  },
};

export const NotFoldedWhenCountFitsWindow: Story = {
  args: {
    comments: buildManyComments(4),
    isLoading: false,
    error: null,
    oldestCount: 2,
    latestCount: 2,
  },
};
