import type { Meta, StoryObj } from '@storybook/react-vite';
import { ConsoleStorySortByColorButton } from './ConsoleStorySortByColorButton';

const meta: Meta<typeof ConsoleStorySortByColorButton> = {
  title: 'Console/ConsoleStorySortByColorButton',
  component: ConsoleStorySortByColorButton,
  args: { onSortByColor: () => undefined },
};

export default meta;

type Story = StoryObj<typeof ConsoleStorySortByColorButton>;

export const Idle: Story = { args: { inProgress: false, error: null } };
export const InProgress: Story = { args: { inProgress: true, error: null } };
export const WithError: Story = {
  args: { inProgress: false, error: 'Sorting failed' },
};
