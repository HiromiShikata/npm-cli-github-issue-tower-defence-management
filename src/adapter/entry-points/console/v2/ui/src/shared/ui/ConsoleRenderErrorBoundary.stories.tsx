import type { Meta, StoryObj } from '@storybook/react-vite';
import { ConsoleRenderErrorBoundary } from './ConsoleRenderErrorBoundary';

const meta = {
  title: 'Shared/ConsoleRenderErrorBoundary',
  component: ConsoleRenderErrorBoundary,
} satisfies Meta<typeof ConsoleRenderErrorBoundary>;

export default meta;
type Story = StoryObj<typeof meta>;

const ThrowingChild = (): never => {
  throw new Error('Storybook render failure');
};

export const RenderThrows: Story = {
  args: {
    children: <ThrowingChild />,
    onOpenV1: () => undefined,
    onReload: () => undefined,
  },
};

export const Healthy: Story = {
  args: {
    children: <div>Healthy console</div>,
    onOpenV1: () => undefined,
    onReload: () => undefined,
  },
};
