import type { Meta, StoryObj } from '@storybook/react-vite';
import {
  Dialog,
  DialogClose,
  DialogCloseButton,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from './dialog';

const meta = {
  title: 'Shared/Dialog',
  component: DialogContent,
} satisfies Meta<typeof DialogContent>;
export default meta;
type Story = StoryObj<typeof meta>;
export const Default: Story = {
  render: () => (
    <Dialog open>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Dialog title</DialogTitle>
          <DialogClose asChild>
            <DialogCloseButton>Close</DialogCloseButton>
          </DialogClose>
        </DialogHeader>
        <p className="mt-4 text-sm text-[#8b949e]">Dialog content</p>
      </DialogContent>
    </Dialog>
  ),
};
