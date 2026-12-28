import type { Meta, StoryObj } from '@storybook/react-vite';
import { ProjectItemCopyCodeButton } from './ProjectItemCopyCodeButton';

const meta = {
  title: 'ProjectItemDetail/ProjectItemCopyCodeButton',
  component: ProjectItemCopyCodeButton,
} satisfies Meta<typeof ProjectItemCopyCodeButton>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Default: Story = {
  args: {
    code: 'const total = 1 + 2;',
  },
};
