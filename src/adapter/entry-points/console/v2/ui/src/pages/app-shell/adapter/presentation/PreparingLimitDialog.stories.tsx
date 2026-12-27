import type { Meta, StoryObj } from '@storybook/react-vite';
import { PreparingLimitDialog } from './PreparingLimitDialog';

const meta = {
  title: 'Console/PreparingLimitDialog',
  component: PreparingLimitDialog,
} satisfies Meta<typeof PreparingLimitDialog>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  args: {
    pjcode: 'acme',
    initialValue: 5,
    onSave: async () => ({ ok: true as const }),
    onClose: () => undefined,
  },
};
