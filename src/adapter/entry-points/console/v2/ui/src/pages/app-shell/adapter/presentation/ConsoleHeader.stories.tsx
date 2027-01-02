import type { Meta, StoryObj } from '@storybook/react-vite';
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterContextProvider,
} from '@tanstack/react-router';
import type { ComponentProps } from 'react';
import {
  counted,
  unavailable,
} from '../../../../usecase/rejectedOperationCountState';
import { ConsoleHeader } from './ConsoleHeader';

const rootRoute = createRootRoute();
const projectRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/projects/$pjcode',
});
const projectTabRoute = createRoute({
  getParentRoute: () => projectRoute,
  path: '$tabSegment',
});
const router = createRouter({
  routeTree: rootRoute.addChildren([
    projectRoute.addChildren([projectTabRoute]),
  ]),
  history: createMemoryHistory({
    initialEntries: ['/projects/acme/todo-by-human'],
  }),
});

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
    rejectedOperationCount: counted(2),
    onSelectVersion: () => undefined,
    onOpenRejectedOperations: () => undefined,
  },
  render: (args: ComponentProps<typeof ConsoleHeader>) => (
    <RouterContextProvider router={router}>
      <ConsoleHeader {...args} />
    </RouterContextProvider>
  ),
};
export const Unavailable: Story = {
  args: {
    ...Default.args,
    rejectedOperationCount: unavailable('IndexedDB unavailable'),
  },
  render: Default.render,
};
