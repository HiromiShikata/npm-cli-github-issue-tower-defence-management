import { act, fireEvent, render, waitFor } from '@testing-library/react';
import type { ConsoleStoryRowField } from '../../logic/consoleStoryRowFields';
import type { ConsoleColor, ConsoleStoryEntry } from '../../logic/types';
import { ConsoleStoryList } from './ConsoleStoryList';

const makeItem = (
  overrides: Partial<ConsoleStoryEntry['items'][0]> = {},
): ConsoleStoryEntry['items'][0] => ({
  number: 1,
  title: 'Sample task',
  url: 'https://github.com/demo/repo/issues/1',
  repo: 'demo/repo',
  nameWithOwner: 'demo/repo',
  projectItemId: 'item-1',
  itemId: 'item-1',
  isPr: false,
  story: 'TDPM Console port',
  status: 'Todo by human',
  agent: null,
  nextActionDate: null,
  nextActionHour: null,
  dependedIssueUrls: [],
  labels: [],
  createdAt: '2026-06-13T08:18:45.000Z',
  relatedOpenPullRequestUrls: [],
  ...overrides,
});

const storyEntries: ConsoleStoryEntry[] = [
  {
    storyName: 'TDPM Console port',
    storyOptionId: '1491051e',
    color: 'BLUE',
    description: '',
    openItemCount: 12,
    storyViewUrl: null,
    items: [],
  },
  {
    storyName: 'Move to Okinawa',
    storyOptionId: '564803ee',
    color: 'PURPLE',
    description: '',
    openItemCount: 0,
    storyViewUrl: null,
    items: [],
  },
];

const grayStoryEntry: ConsoleStoryEntry = {
  storyName: 'Archived Story',
  storyOptionId: 'gray-id',
  color: 'GRAY',
  description: '',
  openItemCount: 3,
  storyViewUrl: null,
  items: [],
};

const entriesWithGray: ConsoleStoryEntry[] = [...storyEntries, grayStoryEntry];

const allDoneStoryEntry: ConsoleStoryEntry = {
  storyName: 'Completed Story',
  storyOptionId: 'done-id',
  color: 'BLUE',
  description: '',
  openItemCount: 1,
  storyViewUrl: null,
  items: [
    makeItem({
      status: 'Done',
      url: 'https://github.com/demo/repo/issues/2',
    }),
  ],
};

const partiallyDoneStoryEntry: ConsoleStoryEntry = {
  storyName: 'In Progress Story',
  storyOptionId: 'partial-id',
  color: 'BLUE',
  description: '',
  openItemCount: 2,
  storyViewUrl: null,
  items: [
    makeItem({
      status: 'Done',
      url: 'https://github.com/demo/repo/issues/3',
    }),
    makeItem({
      status: 'In Progress',
      url: 'https://github.com/demo/repo/issues/4',
    }),
  ],
};

const nonOwnerActionableHiddenCandidateCases: Array<{
  storyName: string;
  storyOptionId: string;
  statuses: string[];
}> = [
  {
    storyName: 'Awaiting Workspace Only Story',
    storyOptionId: 'aw-only-id',
    statuses: ['Awaiting Workspace'],
  },
  {
    storyName: 'Preparation Only Story',
    storyOptionId: 'prep-only-id',
    statuses: ['Preparation'],
  },
  {
    storyName: 'Icebox Only Story',
    storyOptionId: 'icebox-only-id',
    statuses: ['Icebox'],
  },
  {
    storyName: 'Done And Preparation Story',
    storyOptionId: 'done-and-prep-id',
    statuses: ['Done', 'Preparation'],
  },
];

const nonOwnerActionableHiddenCandidateEntries: ConsoleStoryEntry[] =
  nonOwnerActionableHiddenCandidateCases.map((testCase, caseIndex) => ({
    storyName: testCase.storyName,
    storyOptionId: testCase.storyOptionId,
    color: 'BLUE',
    description: '',
    openItemCount: testCase.statuses.length,
    storyViewUrl: null,
    items: testCase.statuses.map((status, itemIndex) =>
      makeItem({
        status,
        url: `https://github.com/demo/repo/issues/${9000 + caseIndex * 10 + itemIndex}`,
      }),
    ),
  }));

const ownerActionableStatusNamesForTest = [
  'Todo by human',
  'Awaiting Owner',
  'Failed Preparation',
  'In Tmux by human',
];

const visibleOwnerActionableCases: Array<{
  storyName: string;
  storyOptionId: string;
  actionableStatus: string;
}> = ownerActionableStatusNamesForTest.map((actionableStatus, caseIndex) => ({
  storyName: `${actionableStatus} Present Story`,
  storyOptionId: `actionable-present-${caseIndex}`,
  actionableStatus,
}));

const visibleOwnerActionableEntries: ConsoleStoryEntry[] =
  visibleOwnerActionableCases.map((testCase, caseIndex) => ({
    storyName: testCase.storyName,
    storyOptionId: testCase.storyOptionId,
    color: 'BLUE',
    description: '',
    openItemCount: 2,
    storyViewUrl: null,
    items: [
      makeItem({
        status: 'Preparation',
        url: `https://github.com/demo/repo/issues/${9100 + caseIndex * 10}`,
      }),
      makeItem({
        status: testCase.actionableStatus,
        url: `https://github.com/demo/repo/issues/${9100 + caseIndex * 10 + 1}`,
      }),
    ],
  }));

const hiddenOnlyByExtendedRuleStoryEntry: ConsoleStoryEntry = {
  storyName: 'Awaiting Workspace Toggle Story',
  storyOptionId: 'toggle-aw-only-id',
  color: 'BLUE',
  description: '',
  openItemCount: 1,
  storyViewUrl: null,
  items: [
    makeItem({
      status: 'Awaiting Workspace',
      url: 'https://github.com/demo/repo/issues/9200',
    }),
  ],
};

const zeroTaskStoryEntryForToggleTest: ConsoleStoryEntry = {
  storyName: 'Zero Task Toggle Story',
  storyOptionId: 'zero-task-toggle-id',
  color: 'BLUE',
  description: '',
  openItemCount: 0,
  storyViewUrl: null,
  items: [],
};

const taskTitleMatchesStoryNameStoryEntry: ConsoleStoryEntry = {
  storyName: 'Task/921',
  storyOptionId: 'task-921-id',
  color: 'BLUE',
  description: '',
  openItemCount: 2,
  storyViewUrl: null,
  items: [
    makeItem({
      title: 'Task/921',
      status: 'Preparation',
      url: 'https://github.com/demo/repo/issues/921',
    }),
    makeItem({
      title: 'Other task',
      status: 'Icebox',
      url: 'https://github.com/demo/repo/issues/922',
    }),
  ],
};

const grayDoneStoryEntry: ConsoleStoryEntry = {
  storyName: 'Archived Done Story',
  storyOptionId: 'gray-done-id',
  color: 'GRAY',
  description: '',
  openItemCount: 1,
  storyViewUrl: null,
  items: [
    makeItem({
      status: 'Done',
      url: 'https://github.com/demo/repo/issues/9400',
    }),
  ],
};

const taskRowsStoryEntry: ConsoleStoryEntry = {
  storyName: 'Task Row Story',
  storyOptionId: 'task-row-id',
  color: 'BLUE',
  description: '',
  openItemCount: 3,
  storyViewUrl: null,
  items: [
    makeItem({
      title: 'Done task',
      status: 'Done',
      url: 'https://github.com/demo/repo/issues/9500',
    }),
    makeItem({
      title: 'Awaiting workspace task',
      status: 'Awaiting Workspace',
      url: 'https://github.com/demo/repo/issues/9501',
    }),
    makeItem({
      title: 'Unset status task',
      status: null,
      url: 'https://github.com/demo/repo/issues/9502',
    }),
  ],
};

const defaultProps = {
  stories: storyEntries,
  isLoading: false,
  error: null,
  hideArchived: true,
  showDone: false,
  onCreateIssue: () => Promise.resolve(),
  onAddStory: () => Promise.resolve(),
  onSelectColor: () => undefined,
  onToggleHideArchived: () => undefined,
  hideTriggered: false,
  hideEmptyStories: false,
  onToggleHideTriggered: () => undefined,
  onToggleHideEmptyStories: () => undefined,
  onReorderStory: () => Promise.resolve(),
  onSortStoriesByColor: () => Promise.resolve(),
  onDeleteStory: () => Promise.resolve(),
  onRenameStory: () => Promise.resolve(),
  onUpdateDescription: () => Promise.resolve(),
  optimisticColors: {} as Record<string, ConsoleColor>,
  colorChangeInFlight: null as string | null,
  colorErrors: {} as Record<string, string>,
  onOpenItem: () => undefined,
  agentOptions: [
    { id: 'agent-developer', name: 'developer', color: 'BLUE' as const },
  ],
  statusFieldOptions: [
    {
      id: 'status-awaiting-owner',
      name: 'Awaiting Owner',
      color: 'GRAY' as const,
    },
  ],
  hiddenRowFields: [] as ConsoleStoryRowField[],
  onToggleRowField: () => undefined,
  taskActions: {
    onSetStory: () => Promise.resolve(),
    onSetAgent: () => Promise.resolve(),
    onSetStatus: () => Promise.resolve(),
    onSetDependedIssueUrl: () => Promise.resolve(),
    onSetNextActionDate: () => Promise.resolve(),
    onSetNextActionHour: () => Promise.resolve(),
  },
};

describe('ConsoleStoryList', () => {
  it('renders each story name and its open item count', () => {
    const { getByText } = render(<ConsoleStoryList {...defaultProps} />);
    expect(getByText('TDPM Console port')).toBeInTheDocument();
    expect(getByText('12')).toBeInTheDocument();
    expect(getByText('Move to Okinawa')).toBeInTheDocument();
    expect(getByText('0')).toBeInTheDocument();
  });

  it('renders a + Add task button for each story row', () => {
    const { getAllByRole } = render(<ConsoleStoryList {...defaultProps} />);
    const buttons = getAllByRole('button', { name: '+ Add task' });
    expect(buttons).toHaveLength(storyEntries.length);
  });

  it('shows the create form when + Add task is clicked', () => {
    const { getAllByRole, getByPlaceholderText } = render(
      <ConsoleStoryList {...defaultProps} />,
    );
    const [firstButton] = getAllByRole('button', { name: '+ Add task' });
    fireEvent.click(firstButton);
    expect(getByPlaceholderText('Issue title')).toBeInTheDocument();
  });

  it('hides the form when + Add task is clicked again on the same row', () => {
    const { getAllByRole, queryByPlaceholderText } = render(
      <ConsoleStoryList {...defaultProps} />,
    );
    const [firstButton] = getAllByRole('button', { name: '+ Add task' });
    fireEvent.click(firstButton);
    fireEvent.click(firstButton);
    expect(queryByPlaceholderText('Issue title')).toBeNull();
  });

  it('calls onCreateIssue with the correct storyName and title', async () => {
    const onCreateIssue = jest.fn().mockResolvedValue(undefined);
    const { getAllByRole, getByPlaceholderText, getByRole } = render(
      <ConsoleStoryList {...defaultProps} onCreateIssue={onCreateIssue} />,
    );
    fireEvent.click(getAllByRole('button', { name: '+ Add task' })[0]);
    fireEvent.change(getByPlaceholderText('Issue title'), {
      target: { value: 'New feature task' },
    });
    fireEvent.click(getByRole('button', { name: 'Create' }));
    await waitFor(() =>
      expect(onCreateIssue).toHaveBeenCalledWith(
        'TDPM Console port',
        'New feature task',
      ),
    );
  });

  it('shows a validation error when Create is clicked with an empty title', () => {
    const { getAllByRole, getByRole, getByText } = render(
      <ConsoleStoryList {...defaultProps} />,
    );
    fireEvent.click(getAllByRole('button', { name: '+ Add task' })[0]);
    fireEvent.click(getByRole('button', { name: 'Create' }));
    expect(getByText('Title is required')).toBeInTheDocument();
  });

  it('closes the form and clears the input after a successful create', async () => {
    const onCreateIssue = jest.fn().mockResolvedValue(undefined);
    const {
      getAllByRole,
      getByPlaceholderText,
      getByRole,
      queryByPlaceholderText,
    } = render(
      <ConsoleStoryList {...defaultProps} onCreateIssue={onCreateIssue} />,
    );
    fireEvent.click(getAllByRole('button', { name: '+ Add task' })[0]);
    fireEvent.change(getByPlaceholderText('Issue title'), {
      target: { value: 'My task' },
    });
    fireEvent.click(getByRole('button', { name: 'Create' }));
    await waitFor(() =>
      expect(queryByPlaceholderText('Issue title')).toBeNull(),
    );
  });

  it('shows an API error when onCreateIssue rejects', async () => {
    const onCreateIssue = jest
      .fn()
      .mockRejectedValue(new Error('Network error'));
    const { getAllByRole, getByPlaceholderText, getByRole, getByText } = render(
      <ConsoleStoryList {...defaultProps} onCreateIssue={onCreateIssue} />,
    );
    fireEvent.click(getAllByRole('button', { name: '+ Add task' })[0]);
    fireEvent.change(getByPlaceholderText('Issue title'), {
      target: { value: 'My task' },
    });
    fireEvent.click(getByRole('button', { name: 'Create' }));
    await waitFor(() => expect(getByText('Network error')).toBeInTheDocument());
  });

  it('shows a loading message when isLoading is true', () => {
    const { getByText } = render(
      <ConsoleStoryList {...defaultProps} stories={[]} isLoading={true} />,
    );
    expect(getByText('Loading stories...')).toBeInTheDocument();
  });

  it('shows an empty message when there are no stories', () => {
    const { getByText } = render(
      <ConsoleStoryList {...defaultProps} stories={[]} />,
    );
    expect(getByText('No active stories')).toBeInTheDocument();
  });

  it('shows an error message when error is set', () => {
    const { getByRole, getByText } = render(
      <ConsoleStoryList {...defaultProps} stories={[]} error="HTTP 503" />,
    );
    expect(getByRole('alert')).toBeInTheDocument();
    expect(getByText(/HTTP 503/)).toBeInTheDocument();
  });

  it('renders story name as a span when storyViewUrl is absent (old JSON format)', () => {
    const oldFormatEntry = {
      storyName: 'TDPM Console port',
      storyOptionId: '1491051e',
      color: 'BLUE',
      openItemCount: 4,
    } as unknown as ConsoleStoryEntry;
    const { getByText } = render(
      <ConsoleStoryList {...defaultProps} stories={[oldFormatEntry]} />,
    );
    const nameEl = getByText('TDPM Console port');
    expect(nameEl.tagName).toBe('SPAN');
  });

  it('renders story name as a span when storyViewUrl is null', () => {
    const { getByText } = render(<ConsoleStoryList {...defaultProps} />);
    const nameEl = getByText('TDPM Console port');
    expect(nameEl.tagName).toBe('SPAN');
  });

  it('renders story name as a span with no href even when storyViewUrl is non-null', () => {
    const entriesWithUrl: ConsoleStoryEntry[] = [
      {
        ...storyEntries[0],
        storyViewUrl:
          'https://github.com/orgs/demo/projects/1/views/1?sliceBy%5Bvalue%5D=TDPM%20Console%20port',
      },
    ];
    const { getByText } = render(
      <ConsoleStoryList {...defaultProps} stories={entriesWithUrl} />,
    );
    const nameEl = getByText('TDPM Console port');
    expect(nameEl.tagName).toBe('SPAN');
    expect(nameEl).not.toHaveAttribute('href');
  });

  it('renders an Add story button', () => {
    const { getByRole } = render(<ConsoleStoryList {...defaultProps} />);
    expect(getByRole('button', { name: 'Add story' })).toBeInTheDocument();
  });

  it('shows the Add story form when Add story button is clicked', () => {
    const { getByRole, getByPlaceholderText } = render(
      <ConsoleStoryList {...defaultProps} />,
    );
    fireEvent.click(getByRole('button', { name: 'Add story' }));
    expect(getByPlaceholderText('Story name')).toBeInTheDocument();
  });

  it('hides the Add story form when Add story button is clicked again', () => {
    const { getByRole, queryByPlaceholderText } = render(
      <ConsoleStoryList {...defaultProps} />,
    );
    fireEvent.click(getByRole('button', { name: 'Add story' }));
    fireEvent.click(getByRole('button', { name: 'Add story' }));
    expect(queryByPlaceholderText('Story name')).toBeNull();
  });

  it('calls onAddStory with the story name and closes the form on success', async () => {
    const onAddStory = jest.fn().mockResolvedValue(undefined);
    const { getByRole, getByPlaceholderText, queryByPlaceholderText } = render(
      <ConsoleStoryList {...defaultProps} onAddStory={onAddStory} />,
    );
    fireEvent.click(getByRole('button', { name: 'Add story' }));
    fireEvent.change(getByPlaceholderText('Story name'), {
      target: { value: 'My new story' },
    });
    fireEvent.click(getByRole('button', { name: 'Create' }));
    await waitFor(() =>
      expect(onAddStory).toHaveBeenCalledWith('My new story', 'RED'),
    );
    await waitFor(() =>
      expect(queryByPlaceholderText('Story name')).toBeNull(),
    );
  });

  it('shows a validation error when Add story Create is clicked with an empty name', () => {
    const { getByRole, getByText } = render(
      <ConsoleStoryList {...defaultProps} />,
    );
    fireEvent.click(getByRole('button', { name: 'Add story' }));
    fireEvent.click(getByRole('button', { name: 'Create' }));
    expect(getByText('Story name is required')).toBeInTheDocument();
  });

  it('shows an API error when onAddStory rejects', async () => {
    const onAddStory = jest.fn().mockRejectedValue(new Error('API failure'));
    const { getByRole, getByPlaceholderText, getByText } = render(
      <ConsoleStoryList {...defaultProps} onAddStory={onAddStory} />,
    );
    fireEvent.click(getByRole('button', { name: 'Add story' }));
    fireEvent.change(getByPlaceholderText('Story name'), {
      target: { value: 'Bad story' },
    });
    fireEvent.click(getByRole('button', { name: 'Create' }));
    await waitFor(() => expect(getByText('API failure')).toBeInTheDocument());
  });

  it('renders Add story button even when there are no stories', () => {
    const { getByRole } = render(
      <ConsoleStoryList {...defaultProps} stories={[]} />,
    );
    expect(getByRole('button', { name: 'Add story' })).toBeInTheDocument();
  });

  describe('overflow menu', () => {
    it('renders a More options button for each story row', () => {
      const { getAllByRole } = render(<ConsoleStoryList {...defaultProps} />);
      const buttons = getAllByRole('button', { name: 'More options' });
      expect(buttons).toHaveLength(storyEntries.length);
    });

    it('opens the overflow menu when More options is clicked', () => {
      const { getAllByRole } = render(<ConsoleStoryList {...defaultProps} />);
      const [firstOverflowBtn] = getAllByRole('button', {
        name: 'More options',
      });
      fireEvent.click(firstOverflowBtn);
      expect(getAllByRole('menuitem').length).toBeGreaterThan(0);
    });

    it('closes the overflow menu when More options is clicked again', () => {
      const { getAllByRole, queryByRole } = render(
        <ConsoleStoryList {...defaultProps} />,
      );
      const [firstOverflowBtn] = getAllByRole('button', {
        name: 'More options',
      });
      fireEvent.click(firstOverflowBtn);
      fireEvent.click(firstOverflowBtn);
      expect(queryByRole('menu')).toBeNull();
    });

    it('closes the overflow menu when clicking outside', () => {
      const { getAllByRole, queryByRole } = render(
        <ConsoleStoryList {...defaultProps} />,
      );
      const [firstOverflowBtn] = getAllByRole('button', {
        name: 'More options',
      });
      fireEvent.click(firstOverflowBtn);
      fireEvent.mouseDown(document.body);
      expect(queryByRole('menu')).toBeNull();
    });

    it('shows Change color, Rename, Edit description, and Delete story options in the menu', () => {
      const { getAllByRole } = render(<ConsoleStoryList {...defaultProps} />);
      const [firstOverflowBtn] = getAllByRole('button', {
        name: 'More options',
      });
      fireEvent.click(firstOverflowBtn);
      expect(getAllByRole('menuitem', { name: 'Change color' })).toHaveLength(
        1,
      );
      expect(getAllByRole('menuitem', { name: 'Rename' })).toHaveLength(1);
      expect(
        getAllByRole('menuitem', { name: 'Edit description' }),
      ).toHaveLength(1);
      expect(getAllByRole('menuitem', { name: 'Delete story' })).toHaveLength(
        1,
      );
    });

    it('opens the color picker dialog when Change color is clicked in the overflow menu', () => {
      const { getAllByRole } = render(<ConsoleStoryList {...defaultProps} />);
      const [firstOverflowBtn] = getAllByRole('button', {
        name: 'More options',
      });
      fireEvent.click(firstOverflowBtn);
      fireEvent.click(getAllByRole('menuitem', { name: 'Change color' })[0]);
      expect(getAllByRole('button', { name: /GRAY \(disable\)/ })).toHaveLength(
        1,
      );
    });

    it('closes the overflow menu after clicking Change color', () => {
      const { getAllByRole, queryByRole } = render(
        <ConsoleStoryList {...defaultProps} />,
      );
      const [firstOverflowBtn] = getAllByRole('button', {
        name: 'More options',
      });
      fireEvent.click(firstOverflowBtn);
      fireEvent.click(getAllByRole('menuitem', { name: 'Change color' })[0]);
      expect(queryByRole('menu')).toBeNull();
    });

    it('disables Change color option when colorChangeInFlight matches that storyOptionId', () => {
      const { getAllByRole } = render(
        <ConsoleStoryList {...defaultProps} colorChangeInFlight="1491051e" />,
      );
      const overflowBtns = getAllByRole('button', { name: 'More options' });
      fireEvent.click(overflowBtns[0]);
      const changeColorItem = getAllByRole('menuitem', {
        name: 'Change color',
      })[0];
      expect(changeColorItem).toBeDisabled();
    });

    it('does not disable Change color option for other stories when colorChangeInFlight is set', () => {
      const { getAllByRole } = render(
        <ConsoleStoryList {...defaultProps} colorChangeInFlight="1491051e" />,
      );
      const overflowBtns = getAllByRole('button', { name: 'More options' });
      fireEvent.click(overflowBtns[1]);
      const changeColorItem = getAllByRole('menuitem', {
        name: 'Change color',
      })[0];
      expect(changeColorItem).not.toBeDisabled();
    });

    it('opens the rename dialog when Rename is clicked in the overflow menu', () => {
      const { getAllByRole, getByPlaceholderText } = render(
        <ConsoleStoryList {...defaultProps} />,
      );
      const [firstOverflowBtn] = getAllByRole('button', {
        name: 'More options',
      });
      fireEvent.click(firstOverflowBtn);
      fireEvent.click(getAllByRole('menuitem', { name: 'Rename' })[0]);
      expect(getByPlaceholderText('Story name')).toBeInTheDocument();
    });

    it('closes the overflow menu after clicking Rename', () => {
      const { getAllByRole, queryByRole } = render(
        <ConsoleStoryList {...defaultProps} />,
      );
      const [firstOverflowBtn] = getAllByRole('button', {
        name: 'More options',
      });
      fireEvent.click(firstOverflowBtn);
      fireEvent.click(getAllByRole('menuitem', { name: 'Rename' })[0]);
      expect(queryByRole('menu')).toBeNull();
    });

    it('opens the description dialog when Edit description is clicked in the overflow menu', () => {
      const { getAllByRole, getByPlaceholderText } = render(
        <ConsoleStoryList {...defaultProps} />,
      );
      const [firstOverflowBtn] = getAllByRole('button', {
        name: 'More options',
      });
      fireEvent.click(firstOverflowBtn);
      fireEvent.click(
        getAllByRole('menuitem', { name: 'Edit description' })[0],
      );
      expect(getByPlaceholderText('Story description')).toBeInTheDocument();
    });

    it('closes the overflow menu after clicking Edit description', () => {
      const { getAllByRole, queryByRole } = render(
        <ConsoleStoryList {...defaultProps} />,
      );
      const [firstOverflowBtn] = getAllByRole('button', {
        name: 'More options',
      });
      fireEvent.click(firstOverflowBtn);
      fireEvent.click(
        getAllByRole('menuitem', { name: 'Edit description' })[0],
      );
      expect(queryByRole('menu')).toBeNull();
    });

    it('shows a confirmation dialog when Delete story is clicked in the overflow menu', () => {
      const { getAllByRole, getByRole } = render(
        <ConsoleStoryList {...defaultProps} />,
      );
      const [firstOverflowBtn] = getAllByRole('button', {
        name: 'More options',
      });
      fireEvent.click(firstOverflowBtn);
      fireEvent.click(getAllByRole('menuitem', { name: 'Delete story' })[0]);
      expect(getByRole('dialog')).toBeInTheDocument();
    });

    it('closes the overflow menu after clicking Delete story', () => {
      const { getAllByRole, queryByRole } = render(
        <ConsoleStoryList {...defaultProps} />,
      );
      const [firstOverflowBtn] = getAllByRole('button', {
        name: 'More options',
      });
      fireEvent.click(firstOverflowBtn);
      fireEvent.click(getAllByRole('menuitem', { name: 'Delete story' })[0]);
      expect(queryByRole('menu')).toBeNull();
    });
  });

  describe('change color', () => {
    it('shows the color palette when Change color is clicked via overflow menu', () => {
      const { getAllByRole } = render(<ConsoleStoryList {...defaultProps} />);
      const [firstOverflowBtn] = getAllByRole('button', {
        name: 'More options',
      });
      fireEvent.click(firstOverflowBtn);
      fireEvent.click(getAllByRole('menuitem', { name: 'Change color' })[0]);
      expect(getAllByRole('button', { name: /GRAY \(disable\)/ })).toHaveLength(
        1,
      );
    });

    it('calls onSelectColor with the correct storyOptionId and color when a swatch is clicked', () => {
      const onSelectColor = jest.fn();
      const { getAllByRole } = render(
        <ConsoleStoryList {...defaultProps} onSelectColor={onSelectColor} />,
      );
      const [firstOverflowBtn] = getAllByRole('button', {
        name: 'More options',
      });
      fireEvent.click(firstOverflowBtn);
      fireEvent.click(getAllByRole('menuitem', { name: 'Change color' })[0]);
      const greenSwatch = getAllByRole('button', { name: 'GREEN' })[0];
      fireEvent.click(greenSwatch);
      expect(onSelectColor).toHaveBeenCalledWith('1491051e', 'GREEN');
    });

    it('closes the palette after a swatch is clicked', () => {
      const { getAllByRole, queryByRole } = render(
        <ConsoleStoryList {...defaultProps} />,
      );
      const [firstOverflowBtn] = getAllByRole('button', {
        name: 'More options',
      });
      fireEvent.click(firstOverflowBtn);
      fireEvent.click(getAllByRole('menuitem', { name: 'Change color' })[0]);
      const greenSwatch = getAllByRole('button', { name: 'GREEN' })[0];
      fireEvent.click(greenSwatch);
      expect(queryByRole('button', { name: /GRAY \(disable\)/ })).toBeNull();
    });

    it('GRAY swatch carries an accessible disable label', () => {
      const { getAllByRole, getByRole } = render(
        <ConsoleStoryList {...defaultProps} />,
      );
      const [firstOverflowBtn] = getAllByRole('button', {
        name: 'More options',
      });
      fireEvent.click(firstOverflowBtn);
      fireEvent.click(getAllByRole('menuitem', { name: 'Change color' })[0]);
      expect(
        getByRole('button', { name: 'GRAY (disable)' }),
      ).toBeInTheDocument();
    });

    it('displays an optimistic color from optimisticColors prop', () => {
      const { getByText } = render(
        <ConsoleStoryList
          {...defaultProps}
          optimisticColors={{ '1491051e': 'RED' }}
        />,
      );
      const storytag =
        getByText('TDPM Console port').closest('.console-storytag');
      expect(storytag).toHaveStyle({
        color: '#f85149',
        borderColor: 'rgba(248,81,73,0.4)',
      });
    });

    it('shows a per-row error message from colorErrors prop', () => {
      const { getByText } = render(
        <ConsoleStoryList
          {...defaultProps}
          colorErrors={{ '1491051e': 'Color update failed' }}
        />,
      );
      expect(getByText('Color update failed')).toBeInTheDocument();
    });
  });

  describe('story description', () => {
    it('shows the description form when Edit description is clicked via overflow menu', () => {
      const { getAllByRole, getByPlaceholderText } = render(
        <ConsoleStoryList {...defaultProps} />,
      );
      const [firstOverflowBtn] = getAllByRole('button', {
        name: 'More options',
      });
      fireEvent.click(firstOverflowBtn);
      fireEvent.click(
        getAllByRole('menuitem', { name: 'Edit description' })[0],
      );
      expect(getByPlaceholderText('Story description')).toBeInTheDocument();
    });

    it('displays description text when story has a non-empty description', () => {
      const withDescription: ConsoleStoryEntry[] = [
        { ...storyEntries[0], description: 'Track all TDPM console work' },
        storyEntries[1],
      ];
      const { getByText } = render(
        <ConsoleStoryList {...defaultProps} stories={withDescription} />,
      );
      expect(getByText('Track all TDPM console work')).toBeInTheDocument();
    });

    it('calls onUpdateDescription with the correct storyOptionId and new description on submit', async () => {
      const onUpdateDescription = jest.fn().mockResolvedValue(undefined);
      const { getAllByRole, getByPlaceholderText, getByRole } = render(
        <ConsoleStoryList
          {...defaultProps}
          onUpdateDescription={onUpdateDescription}
        />,
      );
      const [firstOverflowBtn] = getAllByRole('button', {
        name: 'More options',
      });
      fireEvent.click(firstOverflowBtn);
      fireEvent.click(
        getAllByRole('menuitem', { name: 'Edit description' })[0],
      );
      fireEvent.change(getByPlaceholderText('Story description'), {
        target: { value: 'New description text' },
      });
      fireEvent.click(getByRole('button', { name: 'Save' }));
      await waitFor(() =>
        expect(onUpdateDescription).toHaveBeenCalledWith(
          '1491051e',
          'New description text',
        ),
      );
    });

    it('closes the description form after a successful save', async () => {
      const onUpdateDescription = jest.fn().mockResolvedValue(undefined);
      const { getAllByRole, getByPlaceholderText, getByRole, queryByRole } =
        render(
          <ConsoleStoryList
            {...defaultProps}
            onUpdateDescription={onUpdateDescription}
          />,
        );
      const [firstOverflowBtn] = getAllByRole('button', {
        name: 'More options',
      });
      fireEvent.click(firstOverflowBtn);
      fireEvent.click(
        getAllByRole('menuitem', { name: 'Edit description' })[0],
      );
      fireEvent.change(getByPlaceholderText('Story description'), {
        target: { value: 'Some description' },
      });
      fireEvent.click(getByRole('button', { name: 'Save' }));
      await waitFor(() => expect(queryByRole('textbox')).toBeNull());
    });

    it('allows saving an empty description', async () => {
      const onUpdateDescription = jest.fn().mockResolvedValue(undefined);
      const withDescription: ConsoleStoryEntry[] = [
        { ...storyEntries[0], description: 'Existing description' },
        storyEntries[1],
      ];
      const { getAllByRole, getByPlaceholderText, getByRole } = render(
        <ConsoleStoryList
          {...defaultProps}
          stories={withDescription}
          onUpdateDescription={onUpdateDescription}
        />,
      );
      const [firstOverflowBtn] = getAllByRole('button', {
        name: 'More options',
      });
      fireEvent.click(firstOverflowBtn);
      fireEvent.click(
        getAllByRole('menuitem', { name: 'Edit description' })[0],
      );
      fireEvent.change(getByPlaceholderText('Story description'), {
        target: { value: '' },
      });
      fireEvent.click(getByRole('button', { name: 'Save' }));
      await waitFor(() =>
        expect(onUpdateDescription).toHaveBeenCalledWith('1491051e', ''),
      );
    });
  });

  describe('archived and done visibility controls', () => {
    it('hides gray stories when hideArchived is true', () => {
      const { queryByText } = render(
        <ConsoleStoryList
          {...defaultProps}
          stories={entriesWithGray}
          hideArchived={true}
        />,
      );
      expect(queryByText('Archived Story')).toBeNull();
      expect(queryByText('TDPM Console port')).toBeInTheDocument();
    });

    it('shows gray stories when hideArchived is false without hiding stories already visible', () => {
      const { getByText } = render(
        <ConsoleStoryList
          {...defaultProps}
          stories={entriesWithGray}
          hideArchived={false}
        />,
      );
      expect(getByText('Archived Story')).toBeInTheDocument();
      expect(getByText('TDPM Console port')).toBeInTheDocument();
      expect(getByText('Move to Okinawa')).toBeInTheDocument();
    });

    it('shows a story whose tasks are all at Status Done when showDone is false', () => {
      const { getByText } = render(
        <ConsoleStoryList
          {...defaultProps}
          stories={[...storyEntries, allDoneStoryEntry]}
          showDone={false}
        />,
      );
      expect(getByText('Completed Story')).toBeInTheDocument();
    });

    it('shows a story whose tasks are all at Status Done when showDone is true, independently of hideArchived', () => {
      const { getByText } = render(
        <ConsoleStoryList
          {...defaultProps}
          stories={[...storyEntries, allDoneStoryEntry]}
          showDone={true}
          hideArchived={true}
        />,
      );
      expect(getByText('Completed Story')).toBeInTheDocument();
    });

    it('shows a story whose tasks mix Status Done with another status when showDone is false', () => {
      const { getByText } = render(
        <ConsoleStoryList
          {...defaultProps}
          stories={[...storyEntries, partiallyDoneStoryEntry]}
          showDone={false}
        />,
      );
      expect(getByText('In Progress Story')).toBeInTheDocument();
    });

    it('keeps a zero-task, non-gray story visible when showDone is false', () => {
      const { getByText } = render(
        <ConsoleStoryList {...defaultProps} showDone={false} />,
      );
      expect(getByText('TDPM Console port')).toBeInTheDocument();
      expect(getByText('Move to Okinawa')).toBeInTheDocument();
    });

    it('keeps a zero-task, non-gray story visible when showDone is true', () => {
      const { getByText } = render(
        <ConsoleStoryList {...defaultProps} showDone={true} />,
      );
      expect(getByText('TDPM Console port')).toBeInTheDocument();
      expect(getByText('Move to Okinawa')).toBeInTheDocument();
    });

    it('renders exactly one Hide archived switch and no Done switch even when no story qualifies for the archived filter', () => {
      const { getAllByRole, queryByRole } = render(
        <ConsoleStoryList {...defaultProps} stories={storyEntries} />,
      );
      expect(
        getAllByRole('switch').filter(
          (toggle) => toggle.getAttribute('aria-label') === 'Hide archived',
        ),
      ).toHaveLength(1);
      expect(queryByRole('switch', { name: 'Done' })).toBeNull();
    });

    it('does not render the bottom Show archived or Hide archived button', () => {
      const { queryByRole } = render(
        <ConsoleStoryList
          {...defaultProps}
          stories={[...entriesWithGray, allDoneStoryEntry]}
        />,
      );
      expect(queryByRole('button', { name: 'Show archived' })).toBeNull();
      expect(queryByRole('button', { name: 'Hide archived' })).toBeNull();
    });

    it('calls onToggleHideArchived when the Hide archived switch is clicked', () => {
      const onToggleHideArchived = jest.fn();
      const { getByRole } = render(
        <ConsoleStoryList
          {...defaultProps}
          onToggleHideArchived={onToggleHideArchived}
        />,
      );
      fireEvent.click(getByRole('switch', { name: 'Hide archived' }));
      expect(onToggleHideArchived).toHaveBeenCalledTimes(1);
    });

    it('renders no Done toggle, because Done visibility is controlled only by the Status filter', () => {
      const { queryByRole } = render(
        <ConsoleStoryList {...defaultProps} statusOptionNames={['Done']} />,
      );
      expect(queryByRole('switch', { name: 'Done' })).toBeNull();
    });

    it('shows No active stories when all stories are gray and hideArchived is true', () => {
      const { getByText } = render(
        <ConsoleStoryList
          {...defaultProps}
          stories={[grayStoryEntry]}
          hideArchived={true}
        />,
      );
      expect(getByText('No active stories')).toBeInTheDocument();
    });

    it('shows the fully Done story instead of No active stories when showDone is false', () => {
      const { getByText, queryByText } = render(
        <ConsoleStoryList
          {...defaultProps}
          stories={[allDoneStoryEntry]}
          showDone={false}
        />,
      );
      expect(getByText('Completed Story')).toBeInTheDocument();
      expect(queryByText('No active stories')).toBeNull();
    });

    it('shows each story whose tasks are all at a non-owner-actionable, non-Done status when showDone is false', () => {
      const { getByText } = render(
        <ConsoleStoryList
          {...defaultProps}
          stories={[
            ...storyEntries,
            ...nonOwnerActionableHiddenCandidateEntries,
          ]}
          showDone={false}
        />,
      );
      nonOwnerActionableHiddenCandidateCases.forEach((testCase) => {
        expect(getByText(testCase.storyName)).toBeInTheDocument();
      });
      expect(getByText('TDPM Console port')).toBeInTheDocument();
      expect(getByText('Move to Okinawa')).toBeInTheDocument();
    });

    it('does not hide a story that has at least one task at an owner-actionable status when showDone is false', () => {
      const { getByText } = render(
        <ConsoleStoryList
          {...defaultProps}
          stories={[...storyEntries, ...visibleOwnerActionableEntries]}
          showDone={false}
        />,
      );
      visibleOwnerActionableCases.forEach((testCase) => {
        expect(getByText(testCase.storyName)).toBeInTheDocument();
      });
    });

    it('keeps a story visible across a showDone toggle when its tasks are only at Awaiting Workspace', () => {
      const { getByText, rerender } = render(
        <ConsoleStoryList
          {...defaultProps}
          stories={[...storyEntries, hiddenOnlyByExtendedRuleStoryEntry]}
          showDone={false}
        />,
      );
      expect(getByText('Awaiting Workspace Toggle Story')).toBeInTheDocument();
      rerender(
        <ConsoleStoryList
          {...defaultProps}
          stories={[...storyEntries, hiddenOnlyByExtendedRuleStoryEntry]}
          showDone={true}
        />,
      );
      expect(getByText('Awaiting Workspace Toggle Story')).toBeInTheDocument();
      expect(getByText('TDPM Console port')).toBeInTheDocument();
      expect(getByText('Move to Okinawa')).toBeInTheDocument();
    });

    it('keeps a zero-task story visible across a showDone toggle', () => {
      const { getByText, rerender } = render(
        <ConsoleStoryList
          {...defaultProps}
          stories={[
            zeroTaskStoryEntryForToggleTest,
            hiddenOnlyByExtendedRuleStoryEntry,
          ]}
          showDone={false}
        />,
      );
      expect(getByText('Zero Task Toggle Story')).toBeInTheDocument();
      rerender(
        <ConsoleStoryList
          {...defaultProps}
          stories={[
            zeroTaskStoryEntryForToggleTest,
            hiddenOnlyByExtendedRuleStoryEntry,
          ]}
          showDone={true}
        />,
      );
      expect(getByText('Zero Task Toggle Story')).toBeInTheDocument();
    });

    it('shows a story whose storyName matches the title of one of its own tasks when showDone is false', () => {
      const { getByText } = render(
        <ConsoleStoryList
          {...defaultProps}
          stories={[...storyEntries, taskTitleMatchesStoryNameStoryEntry]}
          showDone={false}
        />,
      );
      expect(getByText('Task/921')).toBeInTheDocument();
    });

    it('keeps every story visible whatever its task statuses are, for both showDone values', () => {
      const storyCases: ConsoleStoryEntry[] = [
        allDoneStoryEntry,
        partiallyDoneStoryEntry,
        hiddenOnlyByExtendedRuleStoryEntry,
        zeroTaskStoryEntryForToggleTest,
        ...nonOwnerActionableHiddenCandidateEntries,
      ];
      const missingStoryCases: string[] = [];
      [false, true].forEach((showDone) => {
        storyCases.forEach((storyEntry) => {
          const { queryByText, unmount } = render(
            <ConsoleStoryList
              {...defaultProps}
              stories={[storyEntry]}
              showDone={showDone}
            />,
          );
          if (queryByText(storyEntry.storyName) === null) {
            missingStoryCases.push(
              `showDone=${showDone}: ${storyEntry.storyName}`,
            );
          }
          unmount();
        });
      });
      expect(missingStoryCases).toEqual([]);
    });

    it('hides Done task rows when showDone is false and shows every task row when showDone is true', () => {
      const taskRowCases: Array<{
        showDone: boolean;
        title: string;
        expectedRendered: boolean;
      }> = [
        { showDone: false, title: 'Done task', expectedRendered: false },
        {
          showDone: false,
          title: 'Awaiting workspace task',
          expectedRendered: true,
        },
        { showDone: false, title: 'Unset status task', expectedRendered: true },
        { showDone: true, title: 'Done task', expectedRendered: true },
        {
          showDone: true,
          title: 'Awaiting workspace task',
          expectedRendered: true,
        },
        { showDone: true, title: 'Unset status task', expectedRendered: true },
      ];
      const mismatches: string[] = [];
      taskRowCases.forEach(({ showDone, title, expectedRendered }) => {
        const { getByRole, queryByText, unmount } = render(
          <ConsoleStoryList
            {...defaultProps}
            stories={[taskRowsStoryEntry]}
            showDone={showDone}
          />,
        );
        fireEvent.click(getByRole('button', { name: 'Show tasks' }));
        const isRendered = queryByText(title) !== null;
        if (isRendered !== expectedRendered) {
          mismatches.push(
            `showDone=${showDone}: "${title}" rendered=${isRendered}`,
          );
        }
        unmount();
      });
      expect(mismatches).toEqual([]);
    });

    it('lists a gray story only when hideArchived is false, whatever showDone is', () => {
      const archivedCases: Array<{
        hideArchived: boolean;
        showDone: boolean;
        expectedVisible: boolean;
      }> = [
        { hideArchived: true, showDone: false, expectedVisible: false },
        { hideArchived: true, showDone: true, expectedVisible: false },
        { hideArchived: false, showDone: false, expectedVisible: true },
        { hideArchived: false, showDone: true, expectedVisible: true },
      ];
      const mismatches: string[] = [];
      archivedCases.forEach(({ hideArchived, showDone, expectedVisible }) => {
        const { getByText, queryByText, unmount } = render(
          <ConsoleStoryList
            {...defaultProps}
            stories={[...storyEntries, grayDoneStoryEntry]}
            hideArchived={hideArchived}
            showDone={showDone}
          />,
        );
        expect(getByText('TDPM Console port')).toBeInTheDocument();
        const isVisible = queryByText('Archived Done Story') !== null;
        if (isVisible !== expectedVisible) {
          mismatches.push(
            `hideArchived=${hideArchived} showDone=${showDone}: visible=${isVisible}`,
          );
        }
        unmount();
      });
      expect(mismatches).toEqual([]);
    });
  });

  describe('reorder buttons', () => {
    it('renders Move up and Move down buttons for each visible story', () => {
      const { getAllByRole } = render(<ConsoleStoryList {...defaultProps} />);
      const upButtons = getAllByRole('button', { name: 'Move up' });
      const downButtons = getAllByRole('button', { name: 'Move down' });
      expect(upButtons).toHaveLength(storyEntries.length);
      expect(downButtons).toHaveLength(storyEntries.length);
    });

    it('disables the Move up button for the first story', () => {
      const { getAllByRole } = render(<ConsoleStoryList {...defaultProps} />);
      const upButtons = getAllByRole('button', { name: 'Move up' });
      expect(upButtons[0]).toBeDisabled();
      expect(upButtons[1]).not.toBeDisabled();
    });

    it('disables the Move down button for the last story', () => {
      const { getAllByRole } = render(<ConsoleStoryList {...defaultProps} />);
      const downButtons = getAllByRole('button', { name: 'Move down' });
      expect(downButtons[0]).not.toBeDisabled();
      expect(downButtons[1]).toBeDisabled();
    });

    it('calls onReorderStory with storyOptionId and up when Move up is clicked', async () => {
      const onReorderStory = jest.fn().mockResolvedValue(undefined);
      const { getAllByRole } = render(
        <ConsoleStoryList {...defaultProps} onReorderStory={onReorderStory} />,
      );
      const upButtons = getAllByRole('button', { name: 'Move up' });
      await act(async () => {
        fireEvent.click(upButtons[1]);
      });
      expect(onReorderStory).toHaveBeenCalledWith('564803ee', 'up', '1491051e');
    });

    it('calls onReorderStory with storyOptionId and down when Move down is clicked', async () => {
      const onReorderStory = jest.fn().mockResolvedValue(undefined);
      const { getAllByRole } = render(
        <ConsoleStoryList {...defaultProps} onReorderStory={onReorderStory} />,
      );
      const downButtons = getAllByRole('button', { name: 'Move down' });
      await act(async () => {
        fireEvent.click(downButtons[0]);
      });
      expect(onReorderStory).toHaveBeenCalledWith(
        '1491051e',
        'down',
        '564803ee',
      );
    });

    it('disables Move up and Move down buttons while reorder is in progress', async () => {
      let resolveReorder: () => void;
      const reorderPromise = new Promise<void>((resolve) => {
        resolveReorder = resolve;
      });
      const onReorderStory = jest.fn().mockReturnValue(reorderPromise);
      const { getAllByRole } = render(
        <ConsoleStoryList {...defaultProps} onReorderStory={onReorderStory} />,
      );
      const downButtons = getAllByRole('button', { name: 'Move down' });
      fireEvent.click(downButtons[0]);
      await waitFor(() => {
        const upButtons = getAllByRole('button', { name: 'Move up' });
        expect(upButtons[0]).toBeDisabled();
        expect(downButtons[0]).toBeDisabled();
      });
      await act(async () => {
        resolveReorder?.();
      });
    });

    it('shows an error message when onReorderStory throws', async () => {
      const onReorderStory = jest
        .fn()
        .mockRejectedValue(new Error('Reorder failed'));
      const { getAllByRole, findByRole } = render(
        <ConsoleStoryList {...defaultProps} onReorderStory={onReorderStory} />,
      );
      const downButtons = getAllByRole('button', { name: 'Move down' });
      await act(async () => {
        fireEvent.click(downButtons[0]);
      });
      const alert = await findByRole('alert');
      expect(alert).toHaveTextContent('Reorder failed');
    });
  });

  describe('rename story', () => {
    it('shows the rename dialog when Rename is clicked via overflow menu', () => {
      const { getAllByRole, getByPlaceholderText } = render(
        <ConsoleStoryList {...defaultProps} />,
      );
      const [firstOverflowBtn] = getAllByRole('button', {
        name: 'More options',
      });
      fireEvent.click(firstOverflowBtn);
      fireEvent.click(getAllByRole('menuitem', { name: 'Rename' })[0]);
      expect(getByPlaceholderText('Story name')).toBeInTheDocument();
    });

    it('pre-fills the input with the current story name', () => {
      const { getAllByRole, getByPlaceholderText } = render(
        <ConsoleStoryList {...defaultProps} />,
      );
      const [firstOverflowBtn] = getAllByRole('button', {
        name: 'More options',
      });
      fireEvent.click(firstOverflowBtn);
      fireEvent.click(getAllByRole('menuitem', { name: 'Rename' })[0]);
      const input = getByPlaceholderText('Story name') as HTMLInputElement;
      expect(input.value).toBe(storyEntries[0].storyName);
    });

    it('calls onRenameStory with the correct storyOptionId and new name on submit', async () => {
      const onRenameStory = jest.fn().mockResolvedValue(undefined);
      const { getAllByRole, getByPlaceholderText, getByRole } = render(
        <ConsoleStoryList {...defaultProps} onRenameStory={onRenameStory} />,
      );
      const [firstOverflowBtn] = getAllByRole('button', {
        name: 'More options',
      });
      fireEvent.click(firstOverflowBtn);
      fireEvent.click(getAllByRole('menuitem', { name: 'Rename' })[0]);
      fireEvent.change(getByPlaceholderText('Story name'), {
        target: { value: 'Renamed story' },
      });
      fireEvent.click(getByRole('button', { name: 'Rename' }));
      await waitFor(() =>
        expect(onRenameStory).toHaveBeenCalledWith('1491051e', 'Renamed story'),
      );
    });

    it('shows a validation error when Rename is clicked with an empty name', () => {
      const { getAllByRole, getByRole, getByText } = render(
        <ConsoleStoryList {...defaultProps} />,
      );
      const [firstOverflowBtn] = getAllByRole('button', {
        name: 'More options',
      });
      fireEvent.click(firstOverflowBtn);
      fireEvent.click(getAllByRole('menuitem', { name: 'Rename' })[0]);
      fireEvent.change(getByRole('textbox'), { target: { value: '' } });
      fireEvent.click(getByRole('button', { name: 'Rename' }));
      expect(getByText('Story name is required')).toBeInTheDocument();
    });

    it('shows Renaming… text on the button while rename is in progress', async () => {
      let resolveRename: () => void;
      const renamePromise = new Promise<void>((resolve) => {
        resolveRename = resolve;
      });
      const onRenameStory = jest.fn().mockReturnValue(renamePromise);
      const { getAllByRole, getByPlaceholderText, getByText } = render(
        <ConsoleStoryList {...defaultProps} onRenameStory={onRenameStory} />,
      );
      const [firstOverflowBtn] = getAllByRole('button', {
        name: 'More options',
      });
      fireEvent.click(firstOverflowBtn);
      fireEvent.click(getAllByRole('menuitem', { name: 'Rename' })[0]);
      fireEvent.change(getByPlaceholderText('Story name'), {
        target: { value: 'New name' },
      });
      fireEvent.click(getAllByRole('button', { name: 'Rename' })[0]);
      await waitFor(() => expect(getByText('Renaming…')).toBeInTheDocument());
      await act(async () => {
        resolveRename?.();
      });
    });

    it('closes the rename form after a successful rename', async () => {
      const onRenameStory = jest.fn().mockResolvedValue(undefined);
      const { getAllByRole, getByPlaceholderText, getByRole, queryByRole } =
        render(
          <ConsoleStoryList {...defaultProps} onRenameStory={onRenameStory} />,
        );
      const [firstOverflowBtn] = getAllByRole('button', {
        name: 'More options',
      });
      fireEvent.click(firstOverflowBtn);
      fireEvent.click(getAllByRole('menuitem', { name: 'Rename' })[0]);
      fireEvent.change(getByPlaceholderText('Story name'), {
        target: { value: 'Renamed story' },
      });
      fireEvent.click(getByRole('button', { name: 'Rename' }));
      await waitFor(() => expect(queryByRole('textbox')).toBeNull());
    });

    it('shows an API error when onRenameStory rejects', async () => {
      const onRenameStory = jest
        .fn()
        .mockRejectedValue(new Error('Rename failed'));
      const { getAllByRole, getByPlaceholderText, getByRole, findByRole } =
        render(
          <ConsoleStoryList {...defaultProps} onRenameStory={onRenameStory} />,
        );
      const [firstOverflowBtn] = getAllByRole('button', {
        name: 'More options',
      });
      fireEvent.click(firstOverflowBtn);
      fireEvent.click(getAllByRole('menuitem', { name: 'Rename' })[0]);
      fireEvent.change(getByPlaceholderText('Story name'), {
        target: { value: 'Bad name' },
      });
      fireEvent.click(getByRole('button', { name: 'Rename' }));
      const alert = await findByRole('alert');
      expect(alert).toHaveTextContent('Rename failed');
    });
  });

  describe('delete story', () => {
    it('shows a confirmation dialog when Delete story is clicked via overflow menu', () => {
      const { getAllByRole, getByRole } = render(
        <ConsoleStoryList {...defaultProps} />,
      );
      const [firstOverflowBtn] = getAllByRole('button', {
        name: 'More options',
      });
      fireEvent.click(firstOverflowBtn);
      fireEvent.click(getAllByRole('menuitem', { name: 'Delete story' })[0]);
      expect(getByRole('dialog')).toBeInTheDocument();
    });

    it('shows the story name in the confirmation dialog', () => {
      const { getAllByRole, getByRole } = render(
        <ConsoleStoryList {...defaultProps} />,
      );
      const [firstOverflowBtn] = getAllByRole('button', {
        name: 'More options',
      });
      fireEvent.click(firstOverflowBtn);
      fireEvent.click(getAllByRole('menuitem', { name: 'Delete story' })[0]);
      const dialog = getByRole('dialog');
      expect(dialog).toHaveTextContent('TDPM Console port');
    });

    it('closes the confirmation dialog when Cancel is clicked', () => {
      const { getAllByRole, queryByRole } = render(
        <ConsoleStoryList {...defaultProps} />,
      );
      const [firstOverflowBtn] = getAllByRole('button', {
        name: 'More options',
      });
      fireEvent.click(firstOverflowBtn);
      fireEvent.click(getAllByRole('menuitem', { name: 'Delete story' })[0]);
      const cancelButton = getAllByRole('button', { name: 'Cancel' })[0];
      fireEvent.click(cancelButton);
      expect(queryByRole('dialog')).toBeNull();
    });

    it('does not render a Delete with child tasks button in the story delete dialog', () => {
      const { getAllByRole, queryAllByRole } = render(
        <ConsoleStoryList {...defaultProps} />,
      );
      const [firstOverflowBtn] = getAllByRole('button', {
        name: 'More options',
      });
      fireEvent.click(firstOverflowBtn);
      fireEvent.click(getAllByRole('menuitem', { name: 'Delete story' })[0]);
      expect(
        queryAllByRole('button', { name: 'Delete with child tasks' }),
      ).toHaveLength(0);
    });

    it('calls onDeleteStory with only the storyOptionId when Keep child tasks is confirmed', async () => {
      const onDeleteStory = jest.fn().mockResolvedValue(undefined);
      const { getAllByRole } = render(
        <ConsoleStoryList {...defaultProps} onDeleteStory={onDeleteStory} />,
      );
      const [firstOverflowBtn] = getAllByRole('button', {
        name: 'More options',
      });
      fireEvent.click(firstOverflowBtn);
      fireEvent.click(getAllByRole('menuitem', { name: 'Delete story' })[0]);
      const confirmButton = getAllByRole('button', {
        name: 'Keep child tasks',
      })[0];
      await act(async () => {
        fireEvent.click(confirmButton);
      });
      expect(onDeleteStory).toHaveBeenCalledWith('1491051e');
    });

    it('closes the dialog after a successful delete', async () => {
      const onDeleteStory = jest.fn().mockResolvedValue(undefined);
      const { getAllByRole, queryByRole } = render(
        <ConsoleStoryList {...defaultProps} onDeleteStory={onDeleteStory} />,
      );
      const [firstOverflowBtn] = getAllByRole('button', {
        name: 'More options',
      });
      fireEvent.click(firstOverflowBtn);
      fireEvent.click(getAllByRole('menuitem', { name: 'Delete story' })[0]);
      const confirmButton = getAllByRole('button', {
        name: 'Keep child tasks',
      })[0];
      await act(async () => {
        fireEvent.click(confirmButton);
      });
      await waitFor(() => expect(queryByRole('dialog')).toBeNull());
    });

    it('shows an error in the dialog when onDeleteStory throws', async () => {
      const onDeleteStory = jest
        .fn()
        .mockRejectedValue(new Error('Delete failed'));
      const { getAllByRole, findByRole } = render(
        <ConsoleStoryList {...defaultProps} onDeleteStory={onDeleteStory} />,
      );
      const [firstOverflowBtn] = getAllByRole('button', {
        name: 'More options',
      });
      fireEvent.click(firstOverflowBtn);
      fireEvent.click(getAllByRole('menuitem', { name: 'Delete story' })[0]);
      const confirmButton = getAllByRole('button', {
        name: 'Keep child tasks',
      })[0];
      await act(async () => {
        fireEvent.click(confirmButton);
      });
      const alert = await findByRole('alert');
      expect(alert).toHaveTextContent('Delete failed');
    });

    it('shows Deleting… text on the confirm button while deletion is in progress', async () => {
      let resolveDelete: () => void;
      const deletePromise = new Promise<void>((resolve) => {
        resolveDelete = resolve;
      });
      const onDeleteStory = jest.fn().mockReturnValue(deletePromise);
      const { getAllByRole, getAllByText } = render(
        <ConsoleStoryList {...defaultProps} onDeleteStory={onDeleteStory} />,
      );
      const [firstOverflowBtn] = getAllByRole('button', {
        name: 'More options',
      });
      fireEvent.click(firstOverflowBtn);
      fireEvent.click(getAllByRole('menuitem', { name: 'Delete story' })[0]);
      const confirmButton = getAllByRole('button', {
        name: 'Keep child tasks',
      })[0];
      fireEvent.click(confirmButton);
      await waitFor(() => expect(getAllByText('Deleting…')).toHaveLength(1));
      await act(async () => {
        resolveDelete?.();
      });
    });
  });

  describe('story task expansion', () => {
    const storyWithItems: ConsoleStoryEntry[] = [
      {
        storyName: 'TDPM Console port',
        storyOptionId: '1491051e',
        color: 'BLUE',
        description: '',
        openItemCount: 2,
        storyViewUrl: null,
        items: [
          makeItem({
            number: 10,
            title: 'Fix login bug',
            url: 'https://github.com/demo/repo/issues/10',
            status: 'Awaiting Owner',
            agent: 'developer',
            nextActionDate: '2026-07-10T00:00:00.000Z',
            nextActionHour: 9,
            dependedIssueUrls: [
              'https://github.com/demo/repo/issues/5',
              'https://github.com/demo/repo/issues/6',
            ],
          }),
          makeItem({
            number: 11,
            title: 'Add analytics',
            url: 'https://github.com/demo/repo/issues/11',
            status: null,
            agent: null,
            nextActionDate: null,
            nextActionHour: null,
            dependedIssueUrls: [],
          }),
        ],
      },
      {
        storyName: 'Move to Okinawa',
        storyOptionId: '564803ee',
        color: 'PURPLE',
        description: '',
        openItemCount: 0,
        storyViewUrl: null,
        items: [],
      },
    ];

    it('renders a chevron button with aria-label Show tasks for each story row', () => {
      const { getAllByRole } = render(
        <ConsoleStoryList {...defaultProps} stories={storyWithItems} />,
      );
      const buttons = getAllByRole('button', { name: 'Show tasks' });
      expect(buttons).toHaveLength(storyWithItems.length);
    });

    it('does not show task rows before Show tasks is clicked', () => {
      const { queryByText } = render(
        <ConsoleStoryList {...defaultProps} stories={storyWithItems} />,
      );
      expect(queryByText('Fix login bug')).toBeNull();
      expect(queryByText('Add analytics')).toBeNull();
    });

    it('shows task titles when Show tasks is clicked', () => {
      const { getAllByRole, getByText } = render(
        <ConsoleStoryList {...defaultProps} stories={storyWithItems} />,
      );
      const [firstShowButton] = getAllByRole('button', { name: 'Show tasks' });
      fireEvent.click(firstShowButton);
      expect(getByText('Fix login bug')).toBeInTheDocument();
      expect(getByText('Add analytics')).toBeInTheDocument();
    });

    it('renders task title as an internal button, not an external link', () => {
      const { getAllByRole, getByRole, queryByRole } = render(
        <ConsoleStoryList {...defaultProps} stories={storyWithItems} />,
      );
      fireEvent.click(getAllByRole('button', { name: 'Show tasks' })[0]);
      const titleButton = getByRole('button', { name: 'Fix login bug' });
      expect(titleButton).toHaveClass('console-story-task-title');
      expect(queryByRole('link', { name: 'Fix login bug' })).toBeNull();
    });

    it('shows status value in the row status pulldown when set', () => {
      const { getAllByRole, getAllByLabelText } = render(
        <ConsoleStoryList {...defaultProps} stories={storyWithItems} />,
      );
      fireEvent.click(getAllByRole('button', { name: 'Show tasks' })[0]);
      expect(getAllByLabelText('Set status')[0]).toHaveDisplayValue(
        'Awaiting Owner',
      );
    });

    it('shows agent value in the row agent pulldown when set', () => {
      const { getAllByRole, getAllByLabelText } = render(
        <ConsoleStoryList {...defaultProps} stories={storyWithItems} />,
      );
      fireEvent.click(getAllByRole('button', { name: 'Show tasks' })[0]);
      expect(getAllByLabelText('Set agent')[0]).toHaveDisplayValue('developer');
    });

    it('shows nextActionDate in the row date input when set', () => {
      const { getAllByRole, getAllByLabelText } = render(
        <ConsoleStoryList {...defaultProps} stories={storyWithItems} />,
      );
      fireEvent.click(getAllByRole('button', { name: 'Show tasks' })[0]);
      expect(getAllByLabelText('Set next action date')[0]).toHaveValue(
        '2026-07-10',
      );
    });

    it('shows nextActionHour in the row hour pulldown when set', () => {
      const { getAllByRole, getAllByLabelText } = render(
        <ConsoleStoryList {...defaultProps} stories={storyWithItems} />,
      );
      fireEvent.click(getAllByRole('button', { name: 'Show tasks' })[0]);
      expect(getAllByLabelText('Set next action hour')[0]).toHaveValue('9');
    });

    it('shows dependedIssueUrls comma-separated in the row text input when set', () => {
      const { getAllByRole, getAllByLabelText } = render(
        <ConsoleStoryList {...defaultProps} stories={storyWithItems} />,
      );
      fireEvent.click(getAllByRole('button', { name: 'Show tasks' })[0]);
      expect(getAllByLabelText('Set depended issue URL')[0]).toHaveValue(
        'https://github.com/demo/repo/issues/5, https://github.com/demo/repo/issues/6',
      );
    });

    it('changes chevron aria-label to Hide tasks after clicking Show tasks', () => {
      const { getAllByRole } = render(
        <ConsoleStoryList {...defaultProps} stories={storyWithItems} />,
      );
      const [firstShowButton] = getAllByRole('button', { name: 'Show tasks' });
      fireEvent.click(firstShowButton);
      expect(
        getAllByRole('button', { name: 'Hide tasks' })[0],
      ).toBeInTheDocument();
    });

    it('hides tasks when Hide tasks is clicked', () => {
      const { getAllByRole, queryByText } = render(
        <ConsoleStoryList {...defaultProps} stories={storyWithItems} />,
      );
      fireEvent.click(getAllByRole('button', { name: 'Show tasks' })[0]);
      fireEvent.click(getAllByRole('button', { name: 'Hide tasks' })[0]);
      expect(queryByText('Fix login bug')).toBeNull();
    });

    it('only expands the clicked story row not others', () => {
      const {
        getAllByRole,
        getByText: getByTextIncludingOptions,
        queryByText,
      } = render(
        <ConsoleStoryList {...defaultProps} stories={storyWithItems} />,
      );
      const getByText = (text: string) =>
        getByTextIncludingOptions(text, { selector: ':not(option)' });
      fireEvent.click(getAllByRole('button', { name: 'Show tasks' })[0]);
      expect(getByText('TDPM Console port')).toBeInTheDocument();
      expect(getByText('Fix login bug')).toBeInTheDocument();
      expect(queryByText('Move to Okinawa tasks')).toBeNull();
    });

    it('calls onOpenItem with the clicked item when its title is activated', () => {
      const onOpenItem = jest.fn();
      const { getAllByRole, getByText } = render(
        <ConsoleStoryList
          {...defaultProps}
          stories={storyWithItems}
          onOpenItem={onOpenItem}
        />,
      );
      fireEvent.click(getAllByRole('button', { name: 'Show tasks' })[0]);
      fireEvent.click(getByText('Fix login bug'));
      expect(onOpenItem).toHaveBeenCalledWith(storyWithItems[0].items[0]);
    });

    it('shows task titles when the story-name badge is clicked', () => {
      const { getAllByRole, getByText } = render(
        <ConsoleStoryList {...defaultProps} stories={storyWithItems} />,
      );
      const [firstStoryNameBadge] = getAllByRole('button', {
        name: 'TDPM Console port',
      });
      fireEvent.click(firstStoryNameBadge);
      expect(getByText('Fix login bug')).toBeInTheDocument();
      expect(getByText('Add analytics')).toBeInTheDocument();
    });

    it('hides tasks when the story-name badge is clicked again', () => {
      const { getAllByRole, queryByText } = render(
        <ConsoleStoryList {...defaultProps} stories={storyWithItems} />,
      );
      const [firstStoryNameBadge] = getAllByRole('button', {
        name: 'TDPM Console port',
      });
      fireEvent.click(firstStoryNameBadge);
      fireEvent.click(firstStoryNameBadge);
      expect(queryByText('Fix login bug')).toBeNull();
    });

    it('collapses the task list when the story-name badge is clicked after the chevron expanded it', () => {
      const { getAllByRole, queryByText } = render(
        <ConsoleStoryList {...defaultProps} stories={storyWithItems} />,
      );
      fireEvent.click(getAllByRole('button', { name: 'Show tasks' })[0]);
      const [firstStoryNameBadge] = getAllByRole('button', {
        name: 'TDPM Console port',
      });
      fireEvent.click(firstStoryNameBadge);
      expect(queryByText('Fix login bug')).toBeNull();
    });

    it('collapses the task list when the chevron is clicked after the story-name badge expanded it', () => {
      const { getAllByRole, queryByText } = render(
        <ConsoleStoryList {...defaultProps} stories={storyWithItems} />,
      );
      const [firstStoryNameBadge] = getAllByRole('button', {
        name: 'TDPM Console port',
      });
      fireEvent.click(firstStoryNameBadge);
      fireEvent.click(getAllByRole('button', { name: 'Hide tasks' })[0]);
      expect(queryByText('Fix login bug')).toBeNull();
    });
  });

  describe('onStoryTaskCreateEdit', () => {
    it('calls onStoryTaskCreateEdit with storyName and title when Edit is clicked after a failed Create', async () => {
      const onStoryTaskCreateEdit = jest.fn();
      const onCreateIssue = jest
        .fn()
        .mockRejectedValue(new Error('Network error'));
      const { getAllByRole, getByPlaceholderText, getByRole, findByRole } =
        render(
          <ConsoleStoryList
            {...defaultProps}
            onCreateIssue={onCreateIssue}
            onStoryTaskCreateEdit={onStoryTaskCreateEdit}
          />,
        );
      fireEvent.click(getAllByRole('button', { name: '+ Add task' })[0]);
      fireEvent.change(getByPlaceholderText('Issue title'), {
        target: { value: 'My new task' },
      });
      fireEvent.click(getByRole('button', { name: 'Create' }));
      await findByRole('alert');
      fireEvent.click(getByRole('button', { name: 'Edit' }));
      expect(onStoryTaskCreateEdit).toHaveBeenCalledWith(
        'TDPM Console port',
        'My new task',
      );
    });

    it('closes the create dialog after Edit is clicked', async () => {
      const onStoryTaskCreateEdit = jest.fn();
      const onCreateIssue = jest
        .fn()
        .mockRejectedValue(new Error('Network error'));
      const {
        getAllByRole,
        getByPlaceholderText,
        getByRole,
        findByRole,
        queryByPlaceholderText,
      } = render(
        <ConsoleStoryList
          {...defaultProps}
          onCreateIssue={onCreateIssue}
          onStoryTaskCreateEdit={onStoryTaskCreateEdit}
        />,
      );
      fireEvent.click(getAllByRole('button', { name: '+ Add task' })[0]);
      fireEvent.change(getByPlaceholderText('Issue title'), {
        target: { value: 'My new task' },
      });
      fireEvent.click(getByRole('button', { name: 'Create' }));
      await findByRole('alert');
      fireEvent.click(getByRole('button', { name: 'Edit' }));
      expect(queryByPlaceholderText('Issue title')).toBeNull();
    });
  });

  describe('characterization: Done task rows on expand', () => {
    const storyWithDoneAndOpenItems: ConsoleStoryEntry[] = [
      {
        storyName: 'TDPM Console port',
        storyOptionId: '1491051e',
        color: 'BLUE',
        description: '',
        openItemCount: 1,
        storyViewUrl: null,
        items: [
          makeItem({
            number: 20,
            title: 'Open task',
            url: 'https://github.com/demo/repo/issues/20',
            status: 'Awaiting Owner',
          }),
          makeItem({
            number: 21,
            title: 'Finished task',
            url: 'https://github.com/demo/repo/issues/21',
            status: 'Done',
          }),
        ],
      },
    ];

    it('hides Done task rows after Show tasks when showDone is false', () => {
      const { getByRole, getByText, queryByText } = render(
        <ConsoleStoryList
          {...defaultProps}
          stories={storyWithDoneAndOpenItems}
          showDone={false}
        />,
      );
      fireEvent.click(getByRole('button', { name: 'Show tasks' }));
      expect(getByText('Open task')).toBeInTheDocument();
      expect(queryByText('Finished task')).toBeNull();
    });

    it('shows Done task rows after Show tasks when showDone is true', () => {
      const { getByRole, getByText } = render(
        <ConsoleStoryList
          {...defaultProps}
          stories={storyWithDoneAndOpenItems}
          showDone={true}
        />,
      );
      fireEvent.click(getByRole('button', { name: 'Show tasks' }));
      expect(getByText('Open task')).toBeInTheDocument();
      expect(getByText('Finished task')).toBeInTheDocument();
    });
  });

  describe('status filter', () => {
    const statusOptionNames = ['Unread', 'In Tmux by agent', 'Done'];
    const filterStories: ConsoleStoryEntry[] = [
      {
        storyName: 'Alpha',
        storyOptionId: 'alpha',
        color: 'BLUE',
        description: '',
        openItemCount: 2,
        storyViewUrl: null,
        items: [
          makeItem({
            number: 30,
            title: 'Alpha unread task',
            url: 'https://github.com/demo/repo/issues/30',
            status: 'Unread',
          }),
          makeItem({
            number: 31,
            title: 'Alpha done task',
            url: 'https://github.com/demo/repo/issues/31',
            status: 'Done',
          }),
        ],
      },
      {
        storyName: 'Beta',
        storyOptionId: 'beta',
        color: 'BLUE',
        description: '',
        openItemCount: 1,
        storyViewUrl: null,
        items: [
          makeItem({
            number: 32,
            title: 'Beta running task',
            url: 'https://github.com/demo/repo/issues/32',
            status: 'In Tmux by agent',
          }),
        ],
      },
      {
        storyName: 'Gamma',
        storyOptionId: 'gamma',
        color: 'BLUE',
        description: '',
        openItemCount: 0,
        storyViewUrl: null,
        items: [],
      },
    ];
    const filterProps = {
      ...defaultProps,
      stories: filterStories,
      statusOptionNames,
      onToggleStatus: () => {},
      onClearStatuses: () => {},
    };
    const filterPropsWithGammaNonMatchingTask = {
      ...filterProps,
      stories: filterStories.map((entry) =>
        entry.storyName === 'Gamma'
          ? {
              ...entry,
              openItemCount: 1,
              items: [
                makeItem({
                  number: 33,
                  title: 'Gamma done task',
                  url: 'https://github.com/demo/repo/issues/33',
                  status: 'Done',
                }),
              ],
            }
          : entry,
      ),
    };

    it('renders one checkbox per status option inside a Status group', () => {
      const { getByRole } = render(
        <ConsoleStoryList {...filterProps} selectedStatuses={[]} />,
      );
      expect(getByRole('group', { name: 'Status' })).toBeInTheDocument();
      expect(
        getByRole('group', { name: 'Status' }).querySelectorAll(
          'input[type="checkbox"]',
        ),
      ).toHaveLength(statusOptionNames.length);
    });

    it('with no selection, shows every story and hides only Done task rows on expand, as before the filter existed', () => {
      const { getByText, getAllByRole, queryByText } = render(
        <ConsoleStoryList {...filterProps} selectedStatuses={[]} />,
      );
      expect(getByText('Alpha')).toBeInTheDocument();
      expect(getByText('Beta')).toBeInTheDocument();
      expect(getByText('Gamma')).toBeInTheDocument();
      fireEvent.click(getAllByRole('button', { name: 'Show tasks' })[0]);
      expect(getByText('Alpha unread task')).toBeInTheDocument();
      expect(queryByText('Alpha done task')).toBeNull();
    });

    it('with one selected status, keeps only stories that have a matching task and shows only matching tasks on expand', () => {
      const { getByText, getAllByRole, queryByText } = render(
        <ConsoleStoryList
          {...filterPropsWithGammaNonMatchingTask}
          selectedStatuses={['Unread']}
        />,
      );
      expect(getByText('Alpha')).toBeInTheDocument();
      expect(queryByText('Beta')).toBeNull();
      expect(queryByText('Gamma')).toBeNull();
      fireEvent.click(getAllByRole('button', { name: 'Show tasks' })[0]);
      expect(getByText('Alpha unread task')).toBeInTheDocument();
      expect(queryByText('Alpha done task')).toBeNull();
    });

    it('with two selected statuses, keeps stories matching either status (union)', () => {
      const { getByText, queryByText } = render(
        <ConsoleStoryList
          {...filterPropsWithGammaNonMatchingTask}
          selectedStatuses={['Unread', 'In Tmux by agent']}
        />,
      );
      expect(getByText('Alpha')).toBeInTheDocument();
      expect(getByText('Beta')).toBeInTheDocument();
      expect(queryByText('Gamma')).toBeNull();
    });

    it('shows Done task rows when Done is selected even while the Done toggle is off', () => {
      const { getByText, getAllByRole, queryByText } = render(
        <ConsoleStoryList
          {...filterProps}
          selectedStatuses={['Done']}
          showDone={false}
        />,
      );
      expect(queryByText('Beta')).toBeNull();
      fireEvent.click(getAllByRole('button', { name: 'Show tasks' })[0]);
      expect(getByText('Alpha done task')).toBeInTheDocument();
      expect(queryByText('Alpha unread task')).toBeNull();
    });

    it('ignores a selected status that is not in the status options', () => {
      const { getByText } = render(
        <ConsoleStoryList
          {...filterProps}
          selectedStatuses={['Removed status']}
        />,
      );
      expect(getByText('Alpha')).toBeInTheDocument();
      expect(getByText('Beta')).toBeInTheDocument();
      expect(getByText('Gamma')).toBeInTheDocument();
    });

    it('ignores an absent selected status but still applies a present one', () => {
      const { getByText, queryByText } = render(
        <ConsoleStoryList
          {...filterProps}
          selectedStatuses={['Removed status', 'Done']}
        />,
      );
      expect(getByText('Alpha')).toBeInTheDocument();
      expect(queryByText('Beta')).toBeNull();
    });

    it('checks the checkbox of each selected status', () => {
      const { getByRole } = render(
        <ConsoleStoryList
          {...filterProps}
          selectedStatuses={['Done', 'Unread']}
        />,
      );
      expect(getByRole('checkbox', { name: 'Done' })).toBeChecked();
      expect(getByRole('checkbox', { name: 'Unread' })).toBeChecked();
      expect(
        getByRole('checkbox', { name: 'In Tmux by agent' }),
      ).not.toBeChecked();
    });

    it('calls onToggleStatus with the status name when its checkbox is clicked', () => {
      const onToggleStatus = jest.fn();
      const { getByRole } = render(
        <ConsoleStoryList
          {...filterProps}
          selectedStatuses={[]}
          onToggleStatus={onToggleStatus}
        />,
      );
      fireEvent.click(getByRole('checkbox', { name: 'Done' }));
      expect(onToggleStatus).toHaveBeenCalledWith('Done');
    });

    it('calls onClearStatuses when the Clear button is clicked', () => {
      const onClearStatuses = jest.fn();
      const { getByRole } = render(
        <ConsoleStoryList
          {...filterProps}
          selectedStatuses={['Done']}
          onClearStatuses={onClearStatuses}
        />,
      );
      fireEvent.click(getByRole('button', { name: 'Clear' }));
      expect(onClearStatuses).toHaveBeenCalledTimes(1);
    });

    it('keeps edge-based Move rules and no title while a status selection is active', () => {
      const cases: {
        label: string;
        selectedStatuses: string[];
        rows: number;
      }[] = [
        {
          label: 'one status leaves one story',
          selectedStatuses: ['Unread'],
          rows: 1,
        },
        {
          label: 'two statuses leave two stories',
          selectedStatuses: ['Unread', 'In Tmux by agent'],
          rows: 2,
        },
      ];
      for (const { label, selectedStatuses, rows } of cases) {
        const { getAllByRole, unmount } = render(
          <ConsoleStoryList
            {...filterPropsWithGammaNonMatchingTask}
            selectedStatuses={selectedStatuses}
          />,
        );
        const upButtons = getAllByRole('button', { name: 'Move up' });
        const downButtons = getAllByRole('button', { name: 'Move down' });
        expect({
          label,
          up: upButtons.length,
          down: downButtons.length,
        }).toEqual({ label, up: rows, down: rows });
        upButtons.forEach((button, index) => {
          expect({
            label,
            disabled: button.hasAttribute('disabled'),
            title: button.getAttribute('title'),
          }).toEqual({
            label,
            disabled: index === 0,
            title: null,
          });
        });
        downButtons.forEach((button, index) => {
          expect({
            label,
            disabled: button.hasAttribute('disabled'),
            title: button.getAttribute('title'),
          }).toEqual({
            label,
            disabled: index === downButtons.length - 1,
            title: null,
          });
        });
        unmount();
      }
    });

    it('calls onReorderStory with the on-screen neighbour while a status selection is active', async () => {
      const onReorderStory = jest.fn().mockResolvedValue(undefined);
      const { getAllByRole } = render(
        <ConsoleStoryList
          {...filterProps}
          selectedStatuses={['Unread', 'In Tmux by agent']}
          onReorderStory={onReorderStory}
        />,
      );
      await act(async () => {
        fireEvent.click(getAllByRole('button', { name: 'Move up' })[1]);
      });
      expect(onReorderStory).toHaveBeenCalledWith('beta', 'up', 'alpha');
    });

    it('keeps the edge-based Move rules and sets no title when no status is selected', () => {
      const { getAllByRole } = render(
        <ConsoleStoryList {...filterProps} selectedStatuses={[]} />,
      );
      const upButtons = getAllByRole('button', { name: 'Move up' });
      const downButtons = getAllByRole('button', { name: 'Move down' });
      expect({
        firstUpDisabled: upButtons[0].hasAttribute('disabled'),
        secondUpDisabled: upButtons[1].hasAttribute('disabled'),
        firstDownDisabled: downButtons[0].hasAttribute('disabled'),
        lastDownDisabled: downButtons[2].hasAttribute('disabled'),
      }).toEqual({
        firstUpDisabled: true,
        secondUpDisabled: false,
        firstDownDisabled: false,
        lastDownDisabled: true,
      });
      for (const button of [...upButtons, ...downButtons]) {
        expect(button).not.toHaveAttribute('title');
      }
    });
  });
});
