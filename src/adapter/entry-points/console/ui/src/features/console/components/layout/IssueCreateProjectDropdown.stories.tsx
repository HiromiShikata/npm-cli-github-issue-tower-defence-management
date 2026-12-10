import type { Meta, StoryObj } from '@storybook/react-vite';
import { userEvent, within } from 'storybook/test';
import { IssueCreateProjectDropdown } from './IssueCreateProjectDropdown';

const meta: Meta<typeof IssueCreateProjectDropdown> = {
  title: 'Console/IssueCreateProjectDropdown',
  component: IssueCreateProjectDropdown,
  args: {
    pjcodes: ['acme', 'beta', 'gamma', 'delta'],
    disabledPjcodes: ['gamma'],
    selectedPjcode: 'acme',
    isDestinationSelected: true,
    disabled: false,
    onSelectDestination: () => {},
    onSelectProject: () => {},
  },
};

export default meta;

type Story = StoryObj<typeof IssueCreateProjectDropdown>;

export const Default: Story = {};

export const DestinationNotSelected: Story = {
  args: {
    isDestinationSelected: false,
  },
};

export const Disabled: Story = {
  args: {
    disabled: true,
  },
};

export const MenuOpen: Story = {
  play: async () => {
    await userEvent.click(
      within(document.body).getByRole('button', { name: 'Project' }),
    );
  },
};
