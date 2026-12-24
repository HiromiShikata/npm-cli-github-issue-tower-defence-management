import type { Meta, StoryObj } from '@storybook/react';
import { ItemTabUndoToast } from './ItemTabUndoToast';

const meta = {
  title: 'Project tab/Undo toast',
  component: ItemTabUndoToast,
} satisfies Meta<typeof ItemTabUndoToast>;
export default meta;
export const Default: StoryObj<typeof meta> = {
  args: {
    message: 'ok → Awaiting Workspace',
    remainingSeconds: 5,
    onUndo: () => undefined,
    onDismiss: () => undefined,
  },
};
