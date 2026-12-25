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
    projects: [
      {
        pjcode: 'acme',
        repositoryNameWithOwner: 'acme/tasks',
        maximumPreparingIssuesCount: 5,
      },
      { pjcode: 'umbrella', maximumPreparingIssuesCount: null },
    ],
    isLoadingProjects: false,
    isSaving: false,
    isClosing: false,
    onSave: async () => undefined,
    onClose: () => undefined,
    error: null,
  },
};
