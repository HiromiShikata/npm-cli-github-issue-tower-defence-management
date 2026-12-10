import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn } from 'storybook/test';
import { ConsoleSavedNoticeToast } from './ConsoleSavedNoticeToast';

const meta: Meta<typeof ConsoleSavedNoticeToast> = {
  title: 'Console/ConsoleSavedNoticeToast',
  component: ConsoleSavedNoticeToast,
};

export default meta;

type Story = StoryObj<typeof ConsoleSavedNoticeToast>;

export const Saved: Story = {
  args: {
    message:
      'Reactivation Trigger saved: depended issue https://github.com/owner/repo/issues/1, 2026-12-14 01:00 UTC',
    onDismiss: fn(),
  },
};
