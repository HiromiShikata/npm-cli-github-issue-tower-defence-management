import type { Meta, StoryObj } from '@storybook/react-vite';
import { ConsoleVersionSelector } from './ConsoleVersionSelector';

const meta: Meta<typeof ConsoleVersionSelector> = {
  title: 'Console/ConsoleVersionSelector',
  component: ConsoleVersionSelector,
  args: {
    selectedVersion: 'v1',
    onSelectVersion: () => {},
  },
};

export default meta;

type Story = StoryObj<typeof ConsoleVersionSelector>;

export const V1Selected: Story = {};

export const V2Selected: Story = {
  args: {
    selectedVersion: 'v2',
  },
};
