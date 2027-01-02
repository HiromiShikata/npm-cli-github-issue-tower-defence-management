import type { Meta, StoryObj } from '@storybook/react-vite';
import { ProjectItemInlineCodeCopy } from './ProjectItemInlineCodeCopy';

const meta = {
  title: 'ProjectItemDetail/ProjectItemInlineCodeCopy',
  component: ProjectItemInlineCodeCopy,
} satisfies Meta<typeof ProjectItemInlineCodeCopy>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Default: Story = {
  args: {
    code: 'npm run fmt',
  },
};
