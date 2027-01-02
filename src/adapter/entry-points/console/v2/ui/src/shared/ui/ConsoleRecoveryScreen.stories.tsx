import type { Meta, StoryObj } from '@storybook/react-vite';
import { ConsoleRecoveryScreen } from './ConsoleRecoveryScreen';

const meta = {
  title: 'Shared/ConsoleRecoveryScreen',
  component: ConsoleRecoveryScreen,
} satisfies Meta<typeof ConsoleRecoveryScreen>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  args: {
    onOpenV1: () => undefined,
    onReload: () => undefined,
  },
};
