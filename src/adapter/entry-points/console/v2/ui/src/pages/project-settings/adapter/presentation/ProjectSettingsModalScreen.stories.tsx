import type { Meta, StoryObj } from '@storybook/react-vite';
import { ProjectSettingsModalScreen } from './ProjectSettingsModalScreen';

const meta = {
  title: 'Console/ProjectSettingsModalScreen',
  component: ProjectSettingsModalScreen,
} satisfies Meta<typeof ProjectSettingsModalScreen>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  args: {
    settings: {
      commentFold: { oldestCount: 2, latestCount: 2 },
      awaitingOwnerListVisibility: {
        showExecutiveSummaryAndActionButton: true,
      },
    },
    onSave: () => undefined,
    onClose: () => undefined,
    error: null,
  },
};
