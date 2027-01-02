import type { Meta, StoryObj } from '@storybook/react-vite';
import { ProjectItemAttachmentMedia } from './ProjectItemAttachmentMedia';

const meta = {
  title: 'ProjectItemDetail/ProjectItemAttachmentMedia',
  component: ProjectItemAttachmentMedia,
} satisfies Meta<typeof ProjectItemAttachmentMedia>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Video: Story = {
  args: {
    url: 'https://github.com/user-attachments/assets/00000000-0000-4000-8000-000000000001',
    itemUrl: 'https://github.com/example-owner/example-repo/issues/1',
  },
};
