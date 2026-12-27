import type { Meta, StoryObj } from '@storybook/react-vite';
import { userEvent } from 'storybook/test';
import type { ConsoleComment } from '../../logic/types';
import { ConsoleCommentComposer } from './ConsoleCommentComposer';

const acceptComment = async (body: string): Promise<ConsoleComment> => ({
  id: 1,
  author: 'HiromiShikata',
  body,
  createdAt: '2026-06-19T11:58:00.000Z',
});

const meta: Meta<typeof ConsoleCommentComposer> = {
  title: 'Console/ConsoleCommentComposer',
  component: ConsoleCommentComposer,
  args: {
    onSubmit: acceptComment,
  },
};

export default meta;

type Story = StoryObj<typeof ConsoleCommentComposer>;

export const ComposerOpen: Story = {
  args: { initiallyOpen: true },
};

export const ComposerCollapsed: Story = {
  args: { initiallyOpen: false },
};

export const ComposerWithFileUpload: Story = {
  args: {
    initiallyOpen: true,
    onUploadFile: async (files: File | File[]) => {
      const file = Array.isArray(files) ? files[0] : files;
      if (file === undefined) throw new Error('no file selected');
      return `![${file.name}](https://github.com/user-attachments/assets/9f0b1c3d-4e5f-4a6b-8c7d-1e2f3a4b5c6d)`;
    },
  },
};

export const ComposerUploadFailure: Story = {
  args: {
    initiallyOpen: true,
    onUploadFile: async () => {
      throw new Error('No GitHub web session is available');
    },
  },
};

export const ComposerRateLimitedUpload: Story = {
  args: {
    initiallyOpen: true,
    onUploadFile: async (files: File | File[]) => {
      const file = Array.isArray(files) ? files[0] : files;
      if (file === undefined) throw new Error('no file selected');
      return JSON.stringify([
        {
          fileName: file.name,
          status: 'failed',
          error: 'GitHub upload rate limit reached',
          rateLimited: true,
          retryNotBeforeEpochMs: Date.now() + 60_000,
        },
      ]);
    },
  },
  play: async ({ canvasElement }) => {
    const fileInput = canvasElement.querySelector(
      "input[type='file']",
    ) as HTMLInputElement;
    await userEvent.upload(fileInput, [
      new File(['binary'], 'shot.png', { type: 'image/png' }),
    ]);
  },
};

export const ComposerWithSavedDraft: Story = {
  args: {
    initiallyOpen: true,
    initialDraft: 'Previously typed text…',
  },
};

export const ComposerWithMoveToAwaitingWorkspace: Story = {
  args: {
    initiallyOpen: true,
    onSubmitAndMoveToAwaitingWorkspace: acceptComment,
  },
};

export const ComposerWithAllActionButtons: Story = {
  args: {
    initiallyOpen: true,
    onOkAndAwaitingWorkspace: () => {},
    onSubmitAndMoveToAwaitingWorkspace: acceptComment,
  },
};

export const ComposerWithOpenChangeNotification: Story = {
  args: {
    initiallyOpen: false,
    onOpenChange: (open: boolean) => {
      console.log('composer open state changed to', open);
    },
  },
};

export const ComposerUploadInProgress: Story = {
  args: {
    initiallyOpen: true,
    initialDraft: 'Investigating the failing deploy.',
    onSubmitAndMoveToAwaitingWorkspace: acceptComment,
    onUploadFile: () => new Promise<string>(() => {}),
  },
  play: async ({ canvasElement }) => {
    const fileInput = canvasElement.querySelector(
      "input[type='file']",
    ) as HTMLInputElement;
    await userEvent.upload(fileInput, [
      new File(['binary'], 'shot.png', { type: 'image/png' }),
    ]);
  },
};

export const ComposerWithHeldAttachment: Story = {
  args: {
    initiallyOpen: true,
    initialDraft: 'Offline screenshot follows.',
    onSubmitAndMoveToAwaitingWorkspace: acceptComment,
    onUploadFile: async (files: File | File[]) => {
      const file = Array.isArray(files) ? files[0] : files;
      if (file === undefined) throw new Error('no file selected');
      return JSON.stringify([
        {
          fileName: file.name,
          status: 'held',
          markdown: `![held upload ${file.name}](held-attachment:shot-1)`,
        },
      ]);
    },
  },
  play: async ({ canvasElement }) => {
    const fileInput = canvasElement.querySelector(
      "input[type='file']",
    ) as HTMLInputElement;
    await userEvent.upload(fileInput, [
      new File(['binary'], 'shot.png', { type: 'image/png' }),
    ]);
  },
};

export const ComposerWithNewCommentNotice: Story = {
  args: {
    initiallyOpen: true,
    initialDraft: 'reply being written',
    newCommentCount: 2,
  },
};
