import { fireEvent, render } from '@testing-library/react';
import * as ReactModule from 'react';
import {
  CONSOLE_STORY_ROW_FIELDS,
  type ConsoleStoryRowField,
} from '../../logic/consoleStoryRowFields';
import type {
  ConsoleFieldOption,
  ConsoleListItem,
  ConsoleStoryEntry,
} from '../../logic/types';
import {
  ConsoleStoryList,
  type ConsoleStoryListProps,
  type ConsoleStoryTaskActions,
} from './ConsoleStoryList';

const item: ConsoleListItem = {
  number: 8001,
  title: 'Row control task',
  url: 'https://github.com/demo/repo/issues/8001',
  repo: 'demo/repo',
  nameWithOwner: 'demo/repo',
  projectItemId: 'item-8001',
  itemId: 'item-8001',
  isPr: false,
  story: 'Row story',
  status: 'Todo by human',
  agent: 'developer',
  nextActionDate: '2026-07-10T00:00:00.000Z',
  nextActionHour: 9,
  dependedIssueUrls: ['https://github.com/demo/repo/issues/5'],
  labels: [],
  createdAt: '2026-06-13T08:18:45.000Z',
  relatedOpenPullRequestUrls: [],
};

const stories: ConsoleStoryEntry[] = [
  {
    storyName: 'Row story',
    storyOptionId: 'row-story',
    color: 'BLUE',
    description: '',
    openItemCount: 1,
    storyViewUrl: null,
    items: [item],
  },
];

const agentOptions: ConsoleFieldOption[] = [
  { id: 'agent-developer', name: 'developer', color: 'BLUE' },
  { id: 'agent-chore', name: 'chore', color: 'GRAY' },
];

const statusFieldOptions: ConsoleFieldOption[] = [
  { id: 'status-todo', name: 'Todo by human', color: 'GRAY' },
  { id: 'status-owner', name: 'Awaiting Owner', color: 'GRAY' },
];

const buildTaskActions = (
  overrides: Partial<ConsoleStoryTaskActions> = {},
): ConsoleStoryTaskActions => ({
  onSetStory: () => Promise.resolve(),
  onSetAgent: () => Promise.resolve(),
  onSetStatus: () => Promise.resolve(),
  onSetDependedIssueUrl: () => Promise.resolve(),
  onSetNextActionDate: () => Promise.resolve(),
  onSetNextActionHour: () => Promise.resolve(),
  ...overrides,
});

const buildProps = (
  overrides: Partial<ConsoleStoryListProps> = {},
): ConsoleStoryListProps => ({
  stories,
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
  optimisticColors: {},
  colorChangeInFlight: null,
  colorErrors: {},
  onOpenItem: () => undefined,
  agentOptions,
  statusFieldOptions,
  hiddenRowFields: [],
  onToggleRowField: () => undefined,
  taskActions: buildTaskActions(),
  ...overrides,
});

const controlLabelByField: Record<ConsoleStoryRowField, string> = {
  story: 'Set story',
  status: 'Set status',
  dependedIssueUrl: 'Set depended issue URL',
  nextActionDate: 'Set next action date',
  nextActionHour: 'Set next action hour',
  agent: 'Set agent',
};

const sortFieldsByDocumentOrder = (
  container: HTMLElement,
  fields: readonly ConsoleStoryRowField[],
): ConsoleStoryRowField[] => {
  const located = fields.map((field) => {
    const control = container.querySelector(
      `[aria-label="${controlLabelByField[field]}"]`,
    );
    if (control === null) {
      throw new Error(`No control rendered for ${field}`);
    }
    return { field, control };
  });
  return located
    .sort((left, right) =>
      left.control.compareDocumentPosition(right.control) &
      Node.DOCUMENT_POSITION_FOLLOWING
        ? -1
        : 1,
    )
    .map(({ field }) => field);
};

const renderRowList = (overrides: Partial<ConsoleStoryListProps> = {}) => {
  const rendered = render(<ConsoleStoryList {...buildProps(overrides)} />);
  fireEvent.click(rendered.getByRole('button', { name: 'Show tasks' }));
  return rendered;
};

describe('ConsoleStoryList task row field order', () => {
  afterEach(() => {
    jest.dontMock('../../logic/consoleStoryRowFields');
    jest.dontMock('react');
    jest.resetModules();
  });

  it('renders every field control of a task row in CONSOLE_STORY_ROW_FIELDS order', () => {
    const { container } = renderRowList();
    const reversedInput = [...CONSOLE_STORY_ROW_FIELDS].reverse();
    expect(sortFieldsByDocumentOrder(container, reversedInput)).toEqual([
      ...CONSOLE_STORY_ROW_FIELDS,
    ]);
  });

  it.each(
    CONSOLE_STORY_ROW_FIELDS.map((hidden) => ({
      hidden,
      hiddenRowFields: [hidden] as ConsoleStoryRowField[],
    })),
  )(
    'keeps CONSOLE_STORY_ROW_FIELDS order when $hidden is hidden',
    ({ hidden, hiddenRowFields }) => {
      const { container } = renderRowList({ hiddenRowFields });
      const remaining = CONSOLE_STORY_ROW_FIELDS.filter(
        (field) => field !== hidden,
      );
      expect(
        sortFieldsByDocumentOrder(container, [...remaining].reverse()),
      ).toEqual(remaining);
    },
  );

  it('keeps CONSOLE_STORY_ROW_FIELDS order when only the first and last fields are shown', () => {
    const shown: ConsoleStoryRowField[] = [
      CONSOLE_STORY_ROW_FIELDS[0],
      CONSOLE_STORY_ROW_FIELDS[CONSOLE_STORY_ROW_FIELDS.length - 1],
    ];
    const { container } = renderRowList({
      hiddenRowFields: CONSOLE_STORY_ROW_FIELDS.filter(
        (field) => !shown.includes(field),
      ),
    });
    expect(sortFieldsByDocumentOrder(container, [...shown].reverse())).toEqual(
      shown,
    );
  });

  it('follows the order exported by consoleStoryRowFields when that order changes', async () => {
    const mockedOrder = [...CONSOLE_STORY_ROW_FIELDS].reverse();
    jest.resetModules();
    jest.doMock('../../logic/consoleStoryRowFields', () => ({
      ...jest.requireActual('../../logic/consoleStoryRowFields'),
      CONSOLE_STORY_ROW_FIELDS: mockedOrder,
    }));
    jest.doMock('react', () => ReactModule);
    const { ConsoleStoryList: MockedOrderConsoleStoryList } =
      await import('./ConsoleStoryList');
    const rendered = render(<MockedOrderConsoleStoryList {...buildProps()} />);
    fireEvent.click(rendered.getByRole('button', { name: 'Show tasks' }));
    expect(
      sortFieldsByDocumentOrder(rendered.container, CONSOLE_STORY_ROW_FIELDS),
    ).toEqual(mockedOrder);
  });
});
