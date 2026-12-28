import type { Meta, StoryObj } from '@storybook/react-vite';
import { ProjectItemTitleEditor } from './ProjectItemTitleEditor';

const meta: Meta<typeof ProjectItemTitleEditor> = {
  title: 'Console V2/ProjectItemTitleEditor',
  component: ProjectItemTitleEditor,
  args: { title: 'Issue title', onRename: () => {} },
};

export default meta;
type Story = StoryObj<typeof ProjectItemTitleEditor>;
export const DisplayMode: Story = {};
