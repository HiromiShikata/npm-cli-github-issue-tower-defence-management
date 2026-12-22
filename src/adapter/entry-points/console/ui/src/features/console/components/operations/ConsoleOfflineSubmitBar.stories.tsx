import type { Meta, StoryObj } from '@storybook/react-vite';
import {
  ConsoleOfflineSubmitBar,
  formatConsoleOfflineSubmitLabel,
} from './ConsoleOfflineSubmitBar';

const DATA_GENERATED_AT = '2026-11-29T04:42:00.000Z';
const NEXT_CHECK = '2026-11-29T04:51:00.000Z';

const queued = [
  {
    id: 'q1',
    label: formatConsoleOfflineSubmitLabel({
      itemNumber: 35360,
      itemTitle: 'Update project status',
      message: 'Status → Done',
    }),
    reason: null,
  },
  {
    id: 'q2',
    label: formatConsoleOfflineSubmitLabel({
      itemNumber: 35356,
      itemTitle: 'Document offline behavior',
      message: 'comment "confirmed"',
    }),
    reason: null,
  },
  {
    id: 'q3',
    label: formatConsoleOfflineSubmitLabel({
      itemNumber: 35290,
      itemTitle: 'Review story assignment',
      message: 'Story → regular / NO STORY',
    }),
    reason: null,
  },
];

const failed = [
  {
    id: 'f1',
    label: formatConsoleOfflineSubmitLabel({
      itemNumber: 35356,
      itemTitle: 'Document offline behavior',
      message: 'comment "confirmed"',
    }),
    reason: '422 Validation Failed',
  },
];

const meta: Meta<typeof ConsoleOfflineSubmitBar> = {
  title: 'Console/ConsoleOfflineSubmitBar',
  component: ConsoleOfflineSubmitBar,
  args: {
    isOnline: true,
    dataGeneratedAt: DATA_GENERATED_AT,
    nextCheckAt: NEXT_CHECK,
    queued: [],
    failed: [],
    flush: null,
    onRetry: () => {},
    onRetryAll: () => {},
    onDiscard: () => {},
  },
};

export default meta;
type Story = StoryObj<typeof ConsoleOfflineSubmitBar>;

export const Hidden: Story = {
  args: { isOnline: true },
};

export const OfflineWithZeroQueued: Story = {
  args: { isOnline: false },
};

export const OfflineWithQueued: Story = {
  args: { isOnline: false, queued },
};

export const OfflineWithQueuedExpanded: Story = {
  args: { isOnline: false, queued },
  play: async ({ canvasElement }) => {
    const toggle = canvasElement.querySelector<HTMLButtonElement>(
      '.console-offline-bar-summary',
    );
    toggle?.click();
  },
};

export const OnlineHeldQueued: Story = {
  args: { isOnline: true, queued },
};

export const BackOnlineSending: Story = {
  args: { isOnline: true, queued, flush: { sent: 1, total: 3 } },
};

export const SendingHeldActionsFromPreviousLoad: Story = {
  args: {
    isOnline: true,
    queued,
    flush: { sent: 0, total: 2, kind: 'previousLoad' },
  },
};

export const Failed: Story = {
  args: { isOnline: true, failed },
};

export const FailedExpanded: Story = {
  args: { isOnline: true, failed },
  play: async ({ canvasElement }) => {
    const toggle = canvasElement.querySelector<HTMLButtonElement>(
      '.console-offline-bar-summary-failed',
    );
    toggle?.click();
  },
};
