import type { Meta, StoryObj } from '@storybook/react-vite';
import { ProjectItemMarkdownEditor } from './ProjectItemMarkdownEditor';

const meta: Meta<typeof ProjectItemMarkdownEditor> = {
  title: 'Console V2/ProjectItemMarkdownEditor',
  component: ProjectItemMarkdownEditor,
  args: { body: 'Issue body', onSave: () => {}, onCancel: () => {} },
};

export default meta;
type Story = StoryObj<typeof ProjectItemMarkdownEditor>;
export const Default: Story = {};
