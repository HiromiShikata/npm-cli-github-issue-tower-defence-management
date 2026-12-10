import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn } from 'storybook/test';
import { ConsoleRareActions } from './ConsoleRareActions';

const meta: Meta<typeof ConsoleRareActions> = {
  title: 'Console/ConsoleRareActions',
  component: ConsoleRareActions,
};

export default meta;

type Story = StoryObj<typeof ConsoleRareActions>;

export const Idle: Story = {
  args: { onOpenReactivationTrigger: fn() },
};

export const Disabled: Story = {
  args: { onOpenReactivationTrigger: null },
};
