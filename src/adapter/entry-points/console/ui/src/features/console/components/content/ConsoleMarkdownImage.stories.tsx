import type { Meta, StoryObj } from '@storybook/react-vite';
import { ConsoleMarkdownImage } from './ConsoleMarkdownImage';

const meta: Meta<typeof ConsoleMarkdownImage> = {
  title: 'Console/ConsoleMarkdownImage',
  component: ConsoleMarkdownImage,
};

export default meta;

type Story = StoryObj<typeof ConsoleMarkdownImage>;

export const FailingSource: Story = {
  args: {
    src: 'https://example.invalid/missing.png',
    alt: 'missing diagram',
  },
};

export const LoadingSource: Story = {
  args: {
    src: 'https://example.invalid/pending.png',
    alt: 'pending diagram',
  },
};
