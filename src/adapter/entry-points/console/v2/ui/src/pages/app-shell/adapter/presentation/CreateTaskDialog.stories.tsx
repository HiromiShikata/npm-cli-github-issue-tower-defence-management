import type { Meta, StoryObj } from '@storybook/react-vite';
import { CreateTaskDialog } from './CreateTaskDialog';

const meta = {
  title: 'Console/CreateTaskDialog',
  component: CreateTaskDialog,
} satisfies Meta<typeof CreateTaskDialog>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  args: {
    stories: [
      {
        storyOptionId: 'story-1',
        name: 'Story one',
        color: 'BLUE',
        description: 'Story',
        order: 1,
      },
    ],
    onSave: async () => ({ ok: true as const }),
    onClose: () => undefined,
  },
};
