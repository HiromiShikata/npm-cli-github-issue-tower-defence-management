import type { Meta, StoryObj } from '@storybook/react-vite';
import { ConsoleCreatedTaskUrlToastStack } from './ConsoleCreatedTaskUrlToastStack';

const meta: Meta<typeof ConsoleCreatedTaskUrlToastStack> = {
  title: 'Console/ConsoleCreatedTaskUrlToastStack',
  component: ConsoleCreatedTaskUrlToastStack,
  args: {
    urls: [
      'https://github.com/HiromiShikata/npm-cli-github-issue-tower-defence-management/issues/845',
      'https://github.com/HiromiShikata/npm-cli-github-issue-tower-defence-management/issues/846',
      'https://github.com/HiromiShikata/npm-cli-github-issue-tower-defence-management/issues/847',
    ],
    onDismiss: () => {},
  },
};

export default meta;

type Story = StoryObj<typeof ConsoleCreatedTaskUrlToastStack>;

export const ThreeCreatedTasks: Story = {};
