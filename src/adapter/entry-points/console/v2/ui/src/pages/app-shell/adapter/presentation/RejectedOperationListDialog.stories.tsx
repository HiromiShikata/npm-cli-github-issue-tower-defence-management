import type { Meta, StoryObj } from '@storybook/react-vite';
import { RejectedOperationListDialog } from './RejectedOperationListDialog';

const meta = {
  title: 'Console/RejectedOperationListDialog',
  component: RejectedOperationListDialog,
} satisfies Meta<typeof RejectedOperationListDialog>;
export default meta;
type Story = StoryObj<typeof meta>;
export const Default: Story = {
  args: {
    open: true,
    now: new Date('2026-12-24T01:02:00Z'),
    failure: null,
    entries: [
      {
        operationId: 'operation-1204',
        kind: 'Status',
        targetLabel: '#1204 Add CSV export to monthly report',
        reason: 'GitHub returned a validation error',
        failedAt: new Date('2026-12-24T01:00:00Z'),
      },
      {
        operationId: 'operation-1205',
        kind: 'Timer',
        targetLabel: 'project-a',
        reason: 'The project is temporarily unavailable',
        failedAt: new Date('2026-12-24T00:58:00Z'),
      },
    ],
    onOpenChange: () => undefined,
    onResend: () => undefined,
    onDiscard: () => undefined,
  },
};

export const ChangeFailed: Story = {
  args: {
    ...Default.args,
    failure: 'Could not change the operation.',
  },
};
