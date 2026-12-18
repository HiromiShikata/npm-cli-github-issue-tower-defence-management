import type { Meta, StoryObj } from '@storybook/react-vite';
import { ConsoleRelativeTime } from './ConsoleRelativeTime';

const meta: Meta<typeof ConsoleRelativeTime> = {
  title: 'Console/ConsoleRelativeTime',
  component: ConsoleRelativeTime,
  args: {
    iso: '2026-06-19T11:59:00.000Z',
    now: Date.parse('2026-06-19T12:00:00.000Z'),
  },
};

export default meta;

type Story = StoryObj<typeof ConsoleRelativeTime>;

export const Default: Story = {};
