import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import { userEvent, waitFor, within } from 'storybook/test';
import type { ConsoleCreateTaskProjectOption } from '../../logic/createTaskProject';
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

const projectOptions: ConsoleCreateTaskProjectOption[] = [
  { pjcode: 'acme', disabled: false },
  { pjcode: 'beta', disabled: false },
  { pjcode: 'gamma', disabled: true },
];

const betaStoryEntries: ConsoleStoryEntry[] = [
  {
    storyName: 'regular / workflow improvement',
    storyOptionId: 'beta-opt-workflow-improvement',
    color: 'BLUE',
    description: '',
    openItemCount: 2,
    storyViewUrl: null,
    items: [],
  },
  {
    storyName: 'regular / release operation',
    storyOptionId: 'beta-opt-release',
    color: 'RED',
    description: '',
    openItemCount: 4,
    storyViewUrl: null,
    items: [],
  },
];

const betaAgentOptions: ConsoleFieldOption[] = [
  { id: 'beta-agent-developer', name: 'developer', color: 'BLUE' },
  { id: 'beta-agent-reviewer', name: 'reviewer', color: 'GRAY' },
];

const projectContents: Record<
  string,
  { storyEntries: ConsoleStoryEntry[]; agentOptions: ConsoleFieldOption[] }
> = {
  acme: { storyEntries, agentOptions },
  beta: { storyEntries: betaStoryEntries, agentOptions: betaAgentOptions },
};

const TargetProjectSwitchingDialog = (
  props: React.ComponentProps<typeof IssueCreateModalDialog>,
) => {
  const [targetPjcode, setTargetPjcode] = useState(
    props.targetPjcode ?? 'acme',
  );
  const contents = projectContents[targetPjcode] ?? projectContents.acme;
  return (
    <IssueCreateModalDialog
      {...props}
      storyEntries={contents.storyEntries}
      agentOptions={contents.agentOptions}
      targetPjcode={targetPjcode}
      onTargetProjectChange={setTargetPjcode}
    />
  );
};

const openProjectMenu = async (label: string): Promise<void> => {
  const button = await waitFor(() =>
    within(document.body).getByRole('button', { name: label }),
  );
  await userEvent.click(button);
};

export const TargetProjectDropdownClosed: Story = {
  args: { projectOptions, targetPjcode: 'acme' },
  render: (args) => <TargetProjectSwitchingDialog {...args} />,
};

export const TargetProjectDropdownOpen: Story = {
  args: { projectOptions, targetPjcode: 'acme' },
  render: (args) => <TargetProjectSwitchingDialog {...args} />,
  play: async () => {
    await openProjectMenu('acme ▾');
  },
};

export const TargetProjectDropdownDisabledOption: Story = {
  args: { projectOptions, targetPjcode: 'acme' },
  render: (args) => <TargetProjectSwitchingDialog {...args} />,
  play: async () => {
    await openProjectMenu('acme ▾');
    const disabledOption = await waitFor(() =>
      within(document.body).getByRole('menuitem', { name: /gamma/ }),
    );
    if (
      !(disabledOption instanceof HTMLButtonElement) ||
      !disabledOption.disabled
    ) {
      throw new Error('The gamma option is not disabled');
    }
  },
};

export const TargetProjectSwitched: Story = {
  args: { projectOptions, targetPjcode: 'acme' },
  render: (args) => <TargetProjectSwitchingDialog {...args} />,
  play: async () => {
    await openProjectMenu('acme ▾');
    const option = await waitFor(() =>
      within(document.body).getByRole('menuitem', { name: 'beta' }),
    );
    await userEvent.click(option);
    await waitFor(() =>
      within(document.body).getByRole('button', { name: 'beta ▾' }),
    );
  },
};

export const TargetProjectLoadFailed: Story = {
  args: {
    projectOptions,
    targetPjcode: 'acme',
    targetProjectError: 'Could not load beta: stories list unavailable',
  },
  render: (args) => <TargetProjectSwitchingDialog {...args} />,
};
