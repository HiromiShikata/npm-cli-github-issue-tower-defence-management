import type { Meta, StoryObj } from '@storybook/react-vite';
import { ConsoleHeader } from './ConsoleHeader';

const meta = {
  title: 'Console/ConsoleHeader',
  component: ConsoleHeader,
} satisfies Meta<typeof ConsoleHeader>;
export default meta;
type Story = StoryObj<typeof meta>;
export const Default: Story = {
  args: {
    pjcode: 'acme',
    tabName: 'Queued',
    selectedVersion: 'v2',
    rejectedOperationCount: 2,
    onSelectVersion: () => undefined,
  },
};
