import type { Meta, StoryObj } from '@storybook/react-vite';
import { ConsoleSnapshotAge } from './ConsoleSnapshotAge';

const meta: Meta<typeof ConsoleSnapshotAge> = {
  title: 'Console/ConsoleSnapshotAge',
  component: ConsoleSnapshotAge,
  args: {
    iso: '2026-06-19T11:59:00.000Z',
    now: Date.parse('2026-06-19T12:00:00.000Z'),
  },
};

export default meta;

type Story = StoryObj<typeof ConsoleSnapshotAge>;

export const Default: Story = {};
