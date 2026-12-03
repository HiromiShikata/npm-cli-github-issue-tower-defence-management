import type { Meta, StoryObj } from '@storybook/react-vite';
import { ConsoleMarkdownImageFrame } from './ConsoleMarkdownImageFrame';

const meta: Meta<typeof ConsoleMarkdownImageFrame> = {
  title: 'Console/ConsoleMarkdownImageFrame',
  component: ConsoleMarkdownImageFrame,
};

export default meta;

type Story = StoryObj<typeof ConsoleMarkdownImageFrame>;

export const Loading: Story = {
  args: {
    status: 'loading',
    src: 'https://example.com/image.png',
    alt: 'diagram preview',
  },
};

export const Failed: Story = {
  args: {
    status: 'failed',
    src: 'https://example.com/image.png',
    alt: 'diagram preview',
  },
};
