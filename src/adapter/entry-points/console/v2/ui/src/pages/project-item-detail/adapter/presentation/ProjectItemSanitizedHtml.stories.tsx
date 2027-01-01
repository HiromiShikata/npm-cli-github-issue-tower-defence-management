import type { Meta, StoryObj } from '@storybook/react-vite';
import { ProjectItemSanitizedHtml } from './ProjectItemSanitizedHtml';

const meta = {
  title: 'ProjectItemDetail/ProjectItemSanitizedHtml',
  component: ProjectItemSanitizedHtml,
} satisfies Meta<typeof ProjectItemSanitizedHtml>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Details: Story = {
  args: {
    className: 'console-markdown-html',
    html: '<details><summary>More</summary><p>Hidden text</p></details>',
  },
};

export const SvgShape: Story = {
  args: {
    className: 'console-mermaid-diagram',
    html: '<svg width="120" height="40"><rect width="120" height="40" fill="#ffdd00"></rect></svg>',
  },
};
