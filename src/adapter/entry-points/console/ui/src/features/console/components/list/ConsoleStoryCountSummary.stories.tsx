import type { Meta, StoryObj } from '@storybook/react-vite';
import { ConsoleStoryCountSummary } from './ConsoleStoryCountSummary';

const meta: Meta<typeof ConsoleStoryCountSummary> = {
  title: 'Console/ConsoleStoryCountSummary',
  component: ConsoleStoryCountSummary,
};

export default meta;

type Story = StoryObj<typeof ConsoleStoryCountSummary>;

export const Filtered: Story = {
  args: {
    counts: {
      tasks: { filtered: 105, total: 412 },
      stories: { filtered: 15, total: 40 },
    },
  },
};

export const NoFilterApplied: Story = {
  args: {
    counts: {
      tasks: { filtered: 412, total: 412 },
      stories: { filtered: 40, total: 40 },
    },
  },
};
