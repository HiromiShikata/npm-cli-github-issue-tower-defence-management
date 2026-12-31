import type { Meta, StoryObj } from '@storybook/react';
import { ItemTabList } from './ItemTabList';

const meta = {
  title: 'Project tab/Item tab list',
  component: ItemTabList,
} satisfies Meta<typeof ItemTabList>;
export default meta;
export const Default: StoryObj<typeof meta> = {
  args: {
    tabName: 'Todo by human',
    list: {
      groups: [],
      agentOptions: [],
      selectedAgent: null,
      okAndAwaitingWorkspaceColor: null,
    },
    showSummaryAndAction: true,
    onAgentFilterChange: () => undefined,
    onItemSelect: () => undefined,
    onOkAndAwaitingWorkspace: () => undefined,
  },
};
