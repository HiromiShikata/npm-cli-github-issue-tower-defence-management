import type { Meta, StoryObj } from '@storybook/react-vite';
import { ProjectItemReferenceLink } from './ProjectItemReferenceLink';

const meta = {
  title: 'ProjectItemDetail/ProjectItemReferenceLink',
  component: ProjectItemReferenceLink,
} satisfies Meta<typeof ProjectItemReferenceLink>;

export default meta;

type Story = StoryObj<typeof meta>;

export const WithTitle: Story = {
  args: {
    href: 'https://github.com/example-owner/example-repo/issues/12',
    fallbackText: '#12',
    number: 12,
    title: 'Fix the sign-in screen',
  },
};

export const WithoutTitle: Story = {
  args: {
    href: 'https://github.com/example-owner/example-repo/issues/12',
    fallbackText: '#12',
    number: 12,
    title: null,
  },
};
