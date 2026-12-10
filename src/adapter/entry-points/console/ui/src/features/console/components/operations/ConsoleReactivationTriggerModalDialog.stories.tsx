import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn } from 'storybook/test';
import { ConsoleReactivationTriggerModalDialog } from './ConsoleReactivationTriggerModalDialog';

const meta: Meta<typeof ConsoleReactivationTriggerModalDialog> = {
  title: 'Console/ConsoleReactivationTriggerModalDialog',
  component: ConsoleReactivationTriggerModalDialog,
};

export default meta;

type Story = StoryObj<typeof ConsoleReactivationTriggerModalDialog>;

export const Open: Story = {
  args: {
    isOpen: true,
    current: {
      dependedIssueUrls: ['https://github.com/owner/repo/issues/1'],
      nextActionDate: '2026-12-14',
      nextActionHour: 1,
    },
    onSave: fn(),
    onCancel: fn(),
  },
};

export const SaveError: Story = {
  args: {
    ...Open.args,
    saveErrorMessage: 'Failed to save reactivation trigger.',
  },
};
