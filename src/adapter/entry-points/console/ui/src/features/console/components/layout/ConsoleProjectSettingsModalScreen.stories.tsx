import type { Meta, StoryObj } from '@storybook/react-vite';
import { ConsoleProjectSettingsModalScreen } from './ConsoleProjectSettingsModalScreen';

const meta: Meta<typeof ConsoleProjectSettingsModalScreen> = {
  title: 'Console/ConsoleProjectSettingsModalScreen',
  component: ConsoleProjectSettingsModalScreen,
  args: {
    pjcodes: ['acme', 'beta', 'gamma'],
    inputValues: { acme: '5', beta: '3', gamma: '8' },
    nameWithOwnerByPjcode: { acme: 'HiromiShikata/umino-corporait-operation' },
    onChangeInput: () => {},
    isLoading: false,
    isSaving: false,
    error: null,
    showExecutiveSummaryAndActionButtonOnAwaitingOwnerList: true,
    onChangeShowExecutiveSummaryAndActionButtonOnAwaitingOwnerList: () => {},
    commentOldestCount: 2,
    commentLatestCount: 2,
    onChangeCommentOldestCount: () => {},
    onChangeCommentLatestCount: () => {},
    onSave: () => {},
    onClose: () => {},
  },
};

export default meta;

type Story = StoryObj<typeof ConsoleProjectSettingsModalScreen>;

export const WithCurrentValues: Story = {};

export const AwaitingOwnerListVisibilityOff: Story = {
  args: {
    showExecutiveSummaryAndActionButtonOnAwaitingOwnerList: false,
  },
};

export const CommentFoldCustomized: Story = {
  args: {
    commentOldestCount: 5,
    commentLatestCount: 7,
  },
};

export const NoCurrentValues: Story = {
  args: {
    inputValues: {},
  },
};

export const Loading: Story = {
  args: {
    isLoading: true,
    inputValues: {},
  },
};

export const Saving: Story = {
  args: {
    isSaving: true,
  },
};

export const WithError: Story = {
  args: {
    error: 'Failed to update project README: HTTP 502',
  },
};
