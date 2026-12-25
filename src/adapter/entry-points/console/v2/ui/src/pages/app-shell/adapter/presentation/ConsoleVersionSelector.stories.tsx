import type { Meta, StoryObj } from '@storybook/react-vite';
import { ConsoleVersionSelector } from './ConsoleVersionSelector';

const meta = {
  title: 'Console/ConsoleVersionSelector',
  component: ConsoleVersionSelector,
} satisfies Meta<typeof ConsoleVersionSelector>;
export default meta;
type Story = StoryObj<typeof meta>;
export const V2: Story = {
  args: { selectedVersion: 'v2', onSelectVersion: () => undefined },
};
