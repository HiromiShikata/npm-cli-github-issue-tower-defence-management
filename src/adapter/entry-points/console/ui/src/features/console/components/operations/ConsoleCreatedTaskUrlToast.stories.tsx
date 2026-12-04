import type { Meta, StoryObj } from '@storybook/react-vite';
import { ConsoleCreatedTaskUrlToast } from './ConsoleCreatedTaskUrlToast';

const meta: Meta<typeof ConsoleCreatedTaskUrlToast> = {
  title: 'Console/ConsoleCreatedTaskUrlToast',
  component: ConsoleCreatedTaskUrlToast,
  args: {
    url: 'https://github.com/HiromiShikata/npm-cli-github-issue-tower-defence-management/issues/845',
    onDismiss: () => {},
  },
};

export default meta;

type Story = StoryObj<typeof ConsoleCreatedTaskUrlToast>;

export const Created: Story = {};
