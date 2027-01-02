import type { Meta, StoryObj } from '@storybook/react-vite';
import { ProjectItemCreatedTaskNotice } from './ProjectItemCreatedTaskNotice';

const meta = {
  title: 'Project Item Detail/Created Task Notice',
  component: ProjectItemCreatedTaskNotice,
} satisfies Meta<typeof ProjectItemCreatedTaskNotice>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  args: { url: 'https://github.com/example/repository/issues/14' },
};
