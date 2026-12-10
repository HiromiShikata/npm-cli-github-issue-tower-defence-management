import { fireEvent, render } from '@testing-library/react';
import type { ConsoleOperationHandlers } from '../../logic/operations';
import {
  consoleAgentOptionsFixture,
  consoleListItemsFixture,
  consoleStatusOptionsFixture,
  consoleStoryOptionsFixture,
} from '../../testing/fixtures';
import { ConsoleOperationMenu } from './ConsoleOperationMenu';

const handlers: ConsoleOperationHandlers = {
  onReview: jest.fn(),
  onSetNextActionDate: jest.fn(),
  onSetStory: jest.fn(),
  onSetAgent: jest.fn(),
  onSetStatus: jest.fn(),
  onSetInTmuxByHuman: jest.fn(),
  onClose: jest.fn(),
  onOkAndAwaitingWorkspace: jest.fn(),
  onDeleteAllComments: jest.fn(),
  onDeleteStory: null,
  onSetDependedIssueUrl: jest.fn(),
};

const prItem = consoleListItemsFixture[0];
const issueItem = consoleListItemsFixture[2];

describe('ConsoleOperationMenu', () => {
  it('shows the review and close groups for a PR on the prs tab', () => {
    const { getByText, queryByText } = render(
      <ConsoleOperationMenu
        tab="prs"
        item={prItem}
        hasPullRequest
        rejectEnabled={false}
        statusOptions={consoleStatusOptionsFixture}
        storyOptions={[]}
        currentStoryName={null}
        currentStoryOptionId={null}
        agentOptions={[]}
        currentAgentName={null}
        handlers={handlers}
        isVisible={true}
      />,
    );
    expect(getByText('Approve & Merge')).toBeInTheDocument();
    expect(getByText('+1d')).toBeInTheDocument();
    expect(getByText('Awaiting Workspace')).toBeInTheDocument();
    expect(getByText('Close')).toBeInTheDocument();
    expect(getByText('Close as not planned')).toBeInTheDocument();
    expect(queryByText('Move to Okinawa')).toBeNull();
    expect(queryByText('TDPM Console port')).toBeNull();
  });

  it('shows +1w skip on the todo-by-human tab', () => {
    const { getByText } = render(
      <ConsoleOperationMenu
        tab="todo-by-human"
        item={issueItem}
        hasPullRequest={false}
        rejectEnabled={false}
        statusOptions={consoleStatusOptionsFixture}
        storyOptions={[]}
        currentStoryName={null}
        currentStoryOptionId={null}
        agentOptions={[]}
        currentAgentName={null}
        handlers={handlers}
        isVisible={true}
      />,
    );
    expect(getByText('+1w skip')).toBeInTheDocument();
  });

  it('hides the review group when there is no pull request', () => {
    const { queryByText } = render(
      <ConsoleOperationMenu
        tab="todo-by-human"
        item={issueItem}
        hasPullRequest={false}
        rejectEnabled={false}
        statusOptions={consoleStatusOptionsFixture}
        storyOptions={[]}
        currentStoryName={null}
        currentStoryOptionId={null}
        agentOptions={[]}
        currentAgentName={null}
        handlers={handlers}
        isVisible={true}
      />,
    );
    expect(queryByText('Approve & Merge')).toBeNull();
    expect(queryByText('Close')).not.toBeNull();
  });

  it('shows status, close and next-action groups on the workflow-blocker tab', () => {
    const { getByText, queryByText } = render(
      <ConsoleOperationMenu
        tab="workflow-blocker"
        item={issueItem}
        hasPullRequest={false}
        rejectEnabled={false}
        statusOptions={consoleStatusOptionsFixture}
        storyOptions={[]}
        currentStoryName={null}
        currentStoryOptionId={null}
        agentOptions={[]}
        currentAgentName={null}
        handlers={handlers}
        isVisible={true}
      />,
    );
    expect(getByText('Awaiting Workspace')).toBeInTheDocument();
    expect(getByText('Close')).toBeInTheDocument();
    expect(getByText('Close as not planned')).toBeInTheDocument();
    expect(getByText('+1d')).toBeInTheDocument();
    expect(queryByText('Move to Okinawa')).toBeNull();
    expect(queryByText('Approve & Merge')).toBeNull();
  });

  it('shows the review group on the workflow-blocker tab when the item has a pull request', () => {
    const { getByText } = render(
      <ConsoleOperationMenu
        tab="workflow-blocker"
        item={prItem}
        hasPullRequest
        rejectEnabled={false}
        statusOptions={consoleStatusOptionsFixture}
        storyOptions={[]}
        currentStoryName={null}
        currentStoryOptionId={null}
        agentOptions={[]}
        currentAgentName={null}
        handlers={handlers}
        isVisible={true}
      />,
    );
    expect(getByText('Approve & Merge')).toBeInTheDocument();
    expect(getByText('Close')).toBeInTheDocument();
  });

  it('forwards the reject-enabled state to the review group', () => {
    const { getByText, rerender } = render(
      <ConsoleOperationMenu
        tab="prs"
        item={prItem}
        hasPullRequest
        rejectEnabled={false}
        statusOptions={consoleStatusOptionsFixture}
        storyOptions={[]}
        currentStoryName={null}
        currentStoryOptionId={null}
        agentOptions={[]}
        currentAgentName={null}
        handlers={handlers}
        isVisible={true}
      />,
    );
    expect(getByText('Reject')).toBeDisabled();
    rerender(
      <ConsoleOperationMenu
        tab="prs"
        item={prItem}
        hasPullRequest
        rejectEnabled={true}
        statusOptions={consoleStatusOptionsFixture}
        storyOptions={[]}
        currentStoryName={null}
        currentStoryOptionId={null}
        agentOptions={[]}
        currentAgentName={null}
        handlers={handlers}
        isVisible={true}
      />,
    );
    expect(getByText('Reject')).not.toBeDisabled();
  });

  it('renders the dangerous actions toggle on all tabs', () => {
    const { getByText } = render(
      <ConsoleOperationMenu
        tab="prs"
        item={prItem}
        hasPullRequest
        rejectEnabled={false}
        statusOptions={consoleStatusOptionsFixture}
        storyOptions={[]}
        currentStoryName={null}
        currentStoryOptionId={null}
        agentOptions={[]}
        currentAgentName={null}
        handlers={handlers}
        isVisible={true}
      />,
    );
    expect(getByText('⚠')).toBeInTheDocument();
  });

  it('renders the dangerous actions toggle in the same row as close actions', () => {
    const { getByText } = render(
      <ConsoleOperationMenu
        tab="prs"
        item={prItem}
        hasPullRequest
        rejectEnabled={false}
        statusOptions={consoleStatusOptionsFixture}
        storyOptions={[]}
        currentStoryName={null}
        currentStoryOptionId={null}
        agentOptions={[]}
        currentAgentName={null}
        handlers={handlers}
        isVisible={true}
      />,
    );
    const dangerButton = getByText('⚠');
    const closeButton = getByText('Close');
    const dangerRow = dangerButton.closest('.console-op-group-bottom-row');
    expect(dangerRow).not.toBeNull();
    expect(dangerRow).toBe(closeButton.closest('.console-op-group-bottom-row'));
  });

  it('renders the rare actions toggle on all tabs', () => {
    const { getByTitle } = render(
      <ConsoleOperationMenu
        tab="prs"
        item={prItem}
        hasPullRequest
        rejectEnabled={false}
        statusOptions={consoleStatusOptionsFixture}
        storyOptions={[]}
        currentStoryName={null}
        currentStoryOptionId={null}
        agentOptions={[]}
        currentAgentName={null}
        handlers={handlers}
        isVisible={true}
      />,
    );
    expect(getByTitle('Rare actions')).toBeInTheDocument();
  });

  it('opens the reactivation trigger from the rare actions button', () => {
    const testCases = [
      {
        onOpenReactivationTrigger: jest.fn(),
        expectedDisabled: false,
      },
      {
        onOpenReactivationTrigger: undefined,
        expectedDisabled: true,
      },
    ];

    testCases.forEach(({ onOpenReactivationTrigger, expectedDisabled }) => {
      const { getByTitle, unmount } = render(
        <ConsoleOperationMenu
          tab="prs"
          item={prItem}
          hasPullRequest
          rejectEnabled={false}
          statusOptions={consoleStatusOptionsFixture}
          storyOptions={[]}
          currentStoryName={null}
          currentStoryOptionId={null}
          agentOptions={[]}
          currentAgentName={null}
          handlers={handlers}
          isVisible={true}
          {...(onOpenReactivationTrigger ? { onOpenReactivationTrigger } : {})}
        />,
      );
      const rareActionsButton = getByTitle('Rare actions');

      if (expectedDisabled) {
        expect(rareActionsButton).toBeDisabled();
      } else {
        expect(rareActionsButton).not.toBeDisabled();
      }
      if (onOpenReactivationTrigger) {
        fireEvent.click(rareActionsButton);
        expect(onOpenReactivationTrigger).toHaveBeenCalledTimes(1);
      }
      unmount();
    });
  });

  it('renders the rare actions toggle in the same row as dangerous and close actions', () => {
    const { getByTitle, getByText } = render(
      <ConsoleOperationMenu
        tab="prs"
        item={prItem}
        hasPullRequest
        rejectEnabled={false}
        statusOptions={consoleStatusOptionsFixture}
        storyOptions={[]}
        currentStoryName={null}
        currentStoryOptionId={null}
        agentOptions={[]}
        currentAgentName={null}
        handlers={handlers}
        isVisible={true}
      />,
    );
    const rareButton = getByTitle('Rare actions');
    const closeButton = getByText('Close');
    const rareRow = rareButton.closest('.console-op-group-bottom-row');
    expect(rareRow).not.toBeNull();
    expect(rareRow).toBe(closeButton.closest('.console-op-group-bottom-row'));
  });

  it('renders the rare actions toggle in the left pair alongside the dangerous actions toggle', () => {
    const { getByTitle, getByText } = render(
      <ConsoleOperationMenu
        tab="prs"
        item={prItem}
        hasPullRequest
        rejectEnabled={false}
        statusOptions={consoleStatusOptionsFixture}
        storyOptions={[]}
        currentStoryName={null}
        currentStoryOptionId={null}
        agentOptions={[]}
        currentAgentName={null}
        handlers={handlers}
        isVisible={true}
      />,
    );
    const rareButton = getByTitle('Rare actions');
    const dangerButton = getByText('⚠');
    const leftPair = rareButton.closest('.console-op-group-left-pair');
    expect(leftPair).not.toBeNull();
    expect(leftPair).toBe(dangerButton.closest('.console-op-group-left-pair'));
  });

  it('shows Delete Story button when onDeleteStory handler is provided', () => {
    const { getByText } = render(
      <ConsoleOperationMenu
        tab="todo-by-human"
        item={issueItem}
        hasPullRequest={false}
        rejectEnabled={false}
        statusOptions={consoleStatusOptionsFixture}
        storyOptions={[]}
        currentStoryName={null}
        currentStoryOptionId={null}
        agentOptions={[]}
        currentAgentName={null}
        handlers={{ ...handlers, onDeleteStory: async () => {} }}
        isVisible={true}
      />,
    );
    fireEvent.click(getByText('⚠'));
    expect(getByText('Delete Story')).toBeInTheDocument();
  });

  it('does not show Delete Story button when onDeleteStory handler is null', () => {
    const { getByText, queryByText } = render(
      <ConsoleOperationMenu
        tab="todo-by-human"
        item={issueItem}
        hasPullRequest={false}
        rejectEnabled={false}
        statusOptions={consoleStatusOptionsFixture}
        storyOptions={[]}
        currentStoryName={null}
        currentStoryOptionId={null}
        agentOptions={[]}
        currentAgentName={null}
        handlers={handlers}
        isVisible={true}
      />,
    );
    fireEvent.click(getByText('⚠'));
    expect(queryByText('Delete Story')).toBeNull();
  });

  it('hides story and agent select dropdowns by default', () => {
    const { queryByRole } = render(
      <ConsoleOperationMenu
        tab="todo-by-human"
        item={issueItem}
        hasPullRequest={false}
        rejectEnabled={false}
        statusOptions={consoleStatusOptionsFixture}
        storyOptions={consoleStoryOptionsFixture}
        currentStoryName={null}
        currentStoryOptionId={null}
        agentOptions={consoleAgentOptionsFixture}
        currentAgentName={null}
        handlers={handlers}
        isVisible={true}
      />,
    );
    expect(queryByRole('combobox', { name: 'Set story' })).toBeNull();
    expect(queryByRole('combobox', { name: 'Set agent' })).toBeNull();
  });

  it('renders story and agent select dropdowns when non-empty options are provided', () => {
    const { getByRole, getByTitle, queryByRole } = render(
      <ConsoleOperationMenu
        tab="todo-by-human"
        item={issueItem}
        hasPullRequest={false}
        rejectEnabled={false}
        statusOptions={consoleStatusOptionsFixture}
        storyOptions={consoleStoryOptionsFixture}
        currentStoryName={null}
        currentStoryOptionId={null}
        agentOptions={consoleAgentOptionsFixture}
        currentAgentName={null}
        handlers={handlers}
        isVisible={true}
      />,
    );
    expect(queryByRole('combobox', { name: 'Set story' })).toBeNull();
    expect(queryByRole('combobox', { name: 'Set agent' })).toBeNull();
    fireEvent.click(getByTitle('Change agent or story'));
    expect(getByRole('combobox', { name: 'Set story' })).toBeInTheDocument();
    expect(getByRole('combobox', { name: 'Set agent' })).toBeInTheDocument();
  });

  it('forwards currentAgentOptionId to the agent select dropdown', () => {
    const duplicateNameAgentOptions = [
      { id: 'menu_agent_dup_1', name: 'developer', color: 'BLUE' as const },
      { id: 'menu_agent_dup_2', name: 'developer', color: 'GRAY' as const },
    ];
    const props = {
      tab: 'todo-by-human' as const,
      item: issueItem,
      hasPullRequest: false,
      rejectEnabled: false,
      statusOptions: consoleStatusOptionsFixture,
      storyOptions: [],
      currentStoryName: null,
      currentStoryOptionId: null,
      agentOptions: duplicateNameAgentOptions,
      currentAgentName: 'developer',
      currentAgentOptionId: 'menu_agent_dup_2',
      handlers,
      isVisible: true,
    };
    const { getByRole, getByTitle } = render(
      <ConsoleOperationMenu {...props} />,
    );
    fireEvent.click(getByTitle('Change agent or story'));
    const select = getByRole('combobox', {
      name: 'Set agent',
    }) as HTMLSelectElement;
    expect(select.value).toBe('menu_agent_dup_2');
  });

  it('shows field selector toggle button when agent or story options are provided', () => {
    const { getByTitle } = render(
      <ConsoleOperationMenu
        tab="todo-by-human"
        item={issueItem}
        hasPullRequest={false}
        rejectEnabled={false}
        statusOptions={consoleStatusOptionsFixture}
        storyOptions={consoleStoryOptionsFixture}
        currentStoryName={null}
        currentStoryOptionId={null}
        agentOptions={[]}
        currentAgentName={null}
        handlers={handlers}
        isVisible={true}
      />,
    );
    expect(getByTitle('Change agent or story')).toBeInTheDocument();
  });

  it('does not show field selector toggle button when both agent and story options are empty', () => {
    const { queryByTitle } = render(
      <ConsoleOperationMenu
        tab="todo-by-human"
        item={issueItem}
        hasPullRequest={false}
        rejectEnabled={false}
        statusOptions={consoleStatusOptionsFixture}
        storyOptions={[]}
        currentStoryName={null}
        currentStoryOptionId={null}
        agentOptions={[]}
        currentAgentName={null}
        handlers={handlers}
        isVisible={true}
      />,
    );
    expect(queryByTitle('Change agent or story')).toBeNull();
  });

  it('toggle button appears when only agentOptions is non-empty and reveals only the agent dropdown', () => {
    const { getByTitle, getByRole, queryByRole } = render(
      <ConsoleOperationMenu
        tab="todo-by-human"
        item={issueItem}
        hasPullRequest={false}
        rejectEnabled={false}
        statusOptions={consoleStatusOptionsFixture}
        storyOptions={[]}
        currentStoryName={null}
        currentStoryOptionId={null}
        agentOptions={consoleAgentOptionsFixture}
        currentAgentName={null}
        handlers={handlers}
        isVisible={true}
      />,
    );
    expect(getByTitle('Change agent or story')).toBeInTheDocument();
    fireEvent.click(getByTitle('Change agent or story'));
    expect(getByRole('combobox', { name: 'Set agent' })).toBeInTheDocument();
    expect(queryByRole('combobox', { name: 'Set story' })).toBeNull();
  });

  it('clicking the toggle button a second time hides the selectors again', () => {
    const { getByTitle, queryByRole } = render(
      <ConsoleOperationMenu
        tab="todo-by-human"
        item={issueItem}
        hasPullRequest={false}
        rejectEnabled={false}
        statusOptions={consoleStatusOptionsFixture}
        storyOptions={consoleStoryOptionsFixture}
        currentStoryName={null}
        currentStoryOptionId={null}
        agentOptions={consoleAgentOptionsFixture}
        currentAgentName={null}
        handlers={handlers}
        isVisible={true}
      />,
    );
    fireEvent.click(getByTitle('Change agent or story'));
    fireEvent.click(getByTitle('Change agent or story'));
    expect(queryByRole('combobox', { name: 'Set story' })).toBeNull();
    expect(queryByRole('combobox', { name: 'Set agent' })).toBeNull();
  });

  it('forwards currentStoryOptionId to ConsoleStorySelectActions so it pre-selects by id over a name collision', () => {
    const collidingStoryOptions = [
      { id: 'story_1', name: 'regular / A', color: 'BLUE' as const },
      { id: 'story_2', name: 'regular / A', color: 'RED' as const },
    ];
    const { getByRole, getByTitle } = render(
      <ConsoleOperationMenu
        tab="todo-by-human"
        item={issueItem}
        hasPullRequest={false}
        rejectEnabled={false}
        statusOptions={consoleStatusOptionsFixture}
        storyOptions={collidingStoryOptions}
        currentStoryName="regular / A"
        currentStoryOptionId="story_2"
        agentOptions={[]}
        currentAgentName={null}
        handlers={handlers}
        isVisible={true}
      />,
    );
    fireEvent.click(getByTitle('Change agent or story'));
    const storySelect = getByRole('combobox', {
      name: 'Set story',
    }) as HTMLSelectElement;
    expect(storySelect.value).toBe('story_2');
  });

  it('renders every button group when isVisible is true', () => {
    const { getByText, getByTitle } = render(
      <ConsoleOperationMenu
        tab="prs"
        item={prItem}
        hasPullRequest
        rejectEnabled={false}
        statusOptions={consoleStatusOptionsFixture}
        storyOptions={consoleStoryOptionsFixture}
        currentStoryName={null}
        currentStoryOptionId={null}
        agentOptions={consoleAgentOptionsFixture}
        currentAgentName={null}
        handlers={handlers}
        isVisible={true}
      />,
    );
    expect(getByText('Approve & Merge')).toBeInTheDocument();
    expect(getByText('+1d')).toBeInTheDocument();
    expect(getByText('Awaiting Workspace')).toBeInTheDocument();
    expect(getByTitle('Change agent or story')).toBeInTheDocument();
    expect(getByTitle('Rare actions')).toBeInTheDocument();
    expect(getByText('⚠')).toBeInTheDocument();
    expect(getByText('Close as not planned')).toBeInTheDocument();
    expect(getByText('Close')).toBeInTheDocument();
  });

  it('renders nothing at all when isVisible is false', () => {
    const { container, queryByText, queryByTitle } = render(
      <ConsoleOperationMenu
        tab="prs"
        item={prItem}
        hasPullRequest
        rejectEnabled={false}
        statusOptions={consoleStatusOptionsFixture}
        storyOptions={consoleStoryOptionsFixture}
        currentStoryName={null}
        currentStoryOptionId={null}
        agentOptions={consoleAgentOptionsFixture}
        currentAgentName={null}
        handlers={handlers}
        isVisible={false}
      />,
    );
    expect(container.firstChild).toBeNull();
    expect(queryByText('Approve & Merge')).toBeNull();
    expect(queryByText('+1d')).toBeNull();
    expect(queryByText('Awaiting Workspace')).toBeNull();
    expect(queryByTitle('Change agent or story')).toBeNull();
    expect(queryByTitle('Rare actions')).toBeNull();
    expect(queryByText('⚠')).toBeNull();
    expect(queryByText('Close as not planned')).toBeNull();
    expect(queryByText('Close')).toBeNull();
  });

  it('never renders a caret-plus-Actions toggle control, whether isVisible is true or false', () => {
    const { rerender, queryByText, queryByTitle } = render(
      <ConsoleOperationMenu
        tab="prs"
        item={prItem}
        hasPullRequest
        rejectEnabled={false}
        statusOptions={consoleStatusOptionsFixture}
        storyOptions={consoleStoryOptionsFixture}
        currentStoryName={null}
        currentStoryOptionId={null}
        agentOptions={consoleAgentOptionsFixture}
        currentAgentName={null}
        handlers={handlers}
        isVisible={true}
      />,
    );
    expect(queryByText('Actions')).toBeNull();
    expect(queryByText('▾')).toBeNull();
    expect(queryByText('▸')).toBeNull();
    expect(queryByTitle('Actions')).toBeNull();

    rerender(
      <ConsoleOperationMenu
        tab="prs"
        item={prItem}
        hasPullRequest
        rejectEnabled={false}
        statusOptions={consoleStatusOptionsFixture}
        storyOptions={consoleStoryOptionsFixture}
        currentStoryName={null}
        currentStoryOptionId={null}
        agentOptions={consoleAgentOptionsFixture}
        currentAgentName={null}
        handlers={handlers}
        isVisible={false}
      />,
    );
    expect(queryByText('Actions')).toBeNull();
    expect(queryByText('▾')).toBeNull();
    expect(queryByText('▸')).toBeNull();
    expect(queryByTitle('Actions')).toBeNull();
  });
});
