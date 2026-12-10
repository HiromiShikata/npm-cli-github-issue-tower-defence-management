import type { Meta, StoryObj } from '@storybook/react-vite';
import { userEvent, waitFor, within } from 'storybook/test';
import type { ConsoleFieldOption, ConsoleStoryEntry } from '../../logic/types';
import { IssueCreateModalDialog } from './IssueCreateModalDialog';

const storyEntries: ConsoleStoryEntry[] = [
  {
    storyName: 'regular / workflow improvement',
    storyOptionId: 'opt-workflow-improvement',
    color: 'BLUE',
    description: '',
    openItemCount: 3,
    storyViewUrl:
      'https://github.com/users/HiromiShikata/projects/48/views/1?filterQuery=story%3A%22regular+%2F+workflow+improvement%22',
    items: [],
  },
  {
    storyName: 'regular / tdpm dashboard & console improvement',
    storyOptionId: 'opt-tdpm-console',
    color: 'GREEN',
    description: '',
    openItemCount: 5,
    storyViewUrl:
      'https://github.com/users/HiromiShikata/projects/48/views/1?filterQuery=story%3A%22regular+%2F+tdpm+dashboard+%26+console+improvement%22',
    items: [],
  },
  {
    storyName: 'regular / infrastructure maintenance',
    storyOptionId: 'opt-infra',
    color: 'YELLOW',
    description: '',
    openItemCount: 1,
    storyViewUrl: null,
    items: [],
  },
];

const manyStoryLabelSuffixes = [
  '',
  ' short',
  ' with a medium description',
  ' with a longer neutral description',
  ' 日本語の中立的な説明',
  ' 日本語の中立的な説明文をここに少し長めに記述する例',
];
const manyStoryColors: ConsoleStoryEntry['color'][] = [
  'BLUE',
  'GREEN',
  'GRAY',
  'RED',
  'YELLOW',
];
const manyStoryEntries: ConsoleStoryEntry[] = Array.from(
  { length: 51 },
  (_unused, index) => {
    const number = String(index + 1).padStart(2, '0');
    return {
      storyName: `Sample story ${number}${manyStoryLabelSuffixes[index % manyStoryLabelSuffixes.length]}`,
      storyOptionId: `opt-sample-${number}`,
      color: manyStoryColors[index % manyStoryColors.length],
      description: '',
      openItemCount: index % 7,
      storyViewUrl: null,
      items: [],
    };
  },
);

const agentOptions: ConsoleFieldOption[] = [
  { id: 'agent-developer', name: 'developer', color: 'BLUE' },
  { id: 'agent-chore', name: 'chore', color: 'GRAY' },
];

const meta: Meta<typeof IssueCreateModalDialog> = {
  title: 'Console/IssueCreateModalDialog',
  component: IssueCreateModalDialog,
  args: {
    storyEntries,
    agentOptions,
    initialDestination: 'project',
    onSubmitProject: () => Promise.resolve(),
    onSubmitWorkflow: () => Promise.resolve(),
    onClose: () => {},
  },
};

export default meta;

type Story = StoryObj<typeof IssueCreateModalDialog>;

export const Default: Story = {};

export const WorkflowDestinationSelected: Story = {
  args: {
    initialDestination: 'workflow',
  },
};

export const NoWorkflowConfigured: Story = {
  args: {
    onSubmitWorkflow: undefined,
  },
};

export const SingleStory: Story = {
  args: {
    storyEntries: [storyEntries[0]],
  },
};

export const ManyStories: Story = {
  args: {
    storyEntries: manyStoryEntries,
  },
};

export const NoAgentOptions: Story = {
  args: {
    agentOptions: [],
  },
};

export const WithFleetTaskCreateUrl: Story = {
  args: {
    fleetTaskCreateUrl:
      'https://github.com/HiromiShikata/test-operation-repo/issues/new',
  },
};

export const WithNewIssueUrl: Story = {
  args: {
    newIssueUrl:
      'https://github.com/HiromiShikata/npm-cli-github-issue-tower-defence-management/issues/new',
  },
};

export const WithFileAttachments: Story = {
  play: async ({ canvasElement }) => {
    const fileInput = canvasElement.querySelector(
      "input[type='file']",
    ) as HTMLInputElement;
    await userEvent.upload(fileInput, [
      new File(['image content'], 'screenshot.png', { type: 'image/png' }),
      new File(['text content'], 'notes.txt', { type: 'text/plain' }),
    ]);
  },
};

export const WithScreenshotPreview: Story = {
  play: async () => {
    const fileInput = document.body.querySelector("input[type='file']");
    if (!(fileInput instanceof HTMLInputElement)) {
      throw new Error('File input is not rendered');
    }
    await userEvent.upload(fileInput, [
      new File(['image content'], 'screenshot.png', { type: 'image/png' }),
    ]);
    const thumbnailButton = await waitFor(() =>
      within(document.body).getByRole('button', { name: 'screenshot.png' }),
    );
    await userEvent.click(thumbnailButton);
  },
};

export const WithProjectSwitcher: Story = {
  args: {
    projectSwitcher: {
      pjcodes: ['acme', 'beta', 'gamma', 'delta'],
      disabledPjcodes: [],
      selectedPjcode: 'acme',
      isLoadingOptions: false,
      loadError: null,
      onSelectProject: () => {},
    },
  },
};

export const WithProjectSwitcherOpen: Story = {
  args: WithProjectSwitcher.args,
  play: async () => {
    await userEvent.click(
      within(document.body).getByRole('button', { name: 'Project acme' }),
    );
  },
};

export const WithProjectSwitcherLoading: Story = {
  args: {
    storyEntries: [],
    agentOptions: [],
    projectSwitcher: {
      pjcodes: ['acme', 'beta', 'gamma', 'delta'],
      disabledPjcodes: [],
      selectedPjcode: 'beta',
      isLoadingOptions: true,
      loadError: null,
      onSelectProject: () => {},
    },
  },
};
