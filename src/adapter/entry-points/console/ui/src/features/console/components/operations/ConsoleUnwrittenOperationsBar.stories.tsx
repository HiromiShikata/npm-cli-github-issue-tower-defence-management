import type { Meta, StoryObj } from '@storybook/react-vite';
import { ConsoleUnwrittenOperationsBar } from './ConsoleUnwrittenOperationsBar';

const meta = {
  title: 'Console/Operations/Unwritten Operations Bar',
  component: ConsoleUnwrittenOperationsBar,
} satisfies Meta<typeof ConsoleUnwrittenOperationsBar>;

export default meta;

export const Empty: StoryObj<typeof meta> = { args: { operations: [] } };

export const Unwritten: StoryObj<typeof meta> = {
  args: {
    operations: [
      {
        id: 'operation-1',
        issueUrl: 'https://github.com/example/repository/issues/42',
        acceptedAt: '2026-12-29T00:00:00.000Z',
      },
      {
        id: 'operation-2',
        issueUrl: null,
        acceptedAt: '2026-12-29T00:01:00.000Z',
      },
    ],
  },
};
