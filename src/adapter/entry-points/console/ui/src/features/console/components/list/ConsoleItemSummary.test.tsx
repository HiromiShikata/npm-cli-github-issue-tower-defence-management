import { fireEvent, render } from '@testing-library/react';
import { warmStoredConsoleItemVideos } from '../../lib/consoleItemDetailPrefetch';
import { formatFullTimestamp } from '../../logic/relativeTime';
import {
  consoleListItemsFixture,
  consoleStatusOptionsFixture,
} from '../../testing/fixtures';
import { ConsoleItemSummary } from './ConsoleItemSummary';

jest.mock('../../lib/consoleItemDetailPrefetch', () => ({
  warmStoredConsoleItemVideos: jest.fn(),
}));

const now = Date.parse('2026-06-19T12:00:00.000Z');
const prItem = consoleListItemsFixture[0];
const issueItem = consoleListItemsFixture[2];

describe('ConsoleItemSummary', () => {
  beforeEach(() => {
    jest.mocked(warmStoredConsoleItemVideos).mockReset();
    jest.mocked(warmStoredConsoleItemVideos).mockResolvedValue(undefined);
  });

  it('renders the number, repository and PR type pills for a pull request', () => {
    const { getByText } = render(
      <ConsoleItemSummary
        item={prItem}
        isActive={false}
        now={now}
        onSelect={() => {}}
      />,
    );
    expect(getByText(`#${prItem.number}`)).toBeInTheDocument();
    expect(getByText(prItem.repo)).toBeInTheDocument();
    expect(getByText('PR')).toBeInTheDocument();
    expect(getByText(prItem.title)).toBeInTheDocument();
  });

  it('renders the Issue type pill for an issue', () => {
    const { getByText } = render(
      <ConsoleItemSummary
        item={issueItem}
        isActive={false}
        now={now}
        onSelect={() => {}}
      />,
    );
    expect(getByText(`#${issueItem.number}`)).toBeInTheDocument();
    expect(getByText('Issue')).toBeInTheDocument();
  });

  it('renders the opened relative time with the full timestamp title', () => {
    const { getByText } = render(
      <ConsoleItemSummary
        item={prItem}
        isActive={false}
        now={now}
        onSelect={() => {}}
      />,
    );
    const createdAt = getByText('2 days ago');
    expect(createdAt).toHaveAttribute(
      'title',
      formatFullTimestamp(prItem.createdAt),
    );
  });

  it('renders the status badge and depended issue url for a pull request, without story', () => {
    const { getByText, queryByText } = render(
      <ConsoleItemSummary
        item={prItem}
        isActive={false}
        now={now}
        onSelect={() => {}}
      />,
    );
    expect(queryByText('Story')).not.toBeInTheDocument();
    expect(queryByText(prItem.story)).not.toBeInTheDocument();
    expect(getByText(prItem.status as string)).toBeInTheDocument();
    expect(getByText('Depended Issue URL')).toBeInTheDocument();
    expect(getByText(prItem.dependedIssueUrls.join(', '))).toBeInTheDocument();
  });

  it('renders the next action date and hour for an issue', () => {
    const { getByText, queryByText } = render(
      <ConsoleItemSummary
        item={issueItem}
        isActive={false}
        now={now}
        onSelect={() => {}}
      />,
    );
    expect(getByText('Next Action Date')).toBeInTheDocument();
    expect(
      getByText((issueItem.nextActionDate as string).slice(0, 10)),
    ).toBeInTheDocument();
    expect(getByText('Next Action Hour')).toBeInTheDocument();
    expect(getByText(String(issueItem.nextActionHour))).toBeInTheDocument();
    expect(queryByText('Depended Issue URL')).not.toBeInTheDocument();
  });

  it('omits the status badge when the item has no status', () => {
    const itemWithoutStatus = { ...prItem, status: null };
    const { container } = render(
      <ConsoleItemSummary
        item={itemWithoutStatus}
        isActive={false}
        now={now}
        onSelect={() => {}}
      />,
    );
    expect(container.querySelector('.console-item-status-badge')).toBeNull();
  });

  it('reports the item on click', () => {
    const onSelect = jest.fn();
    const { getByRole } = render(
      <ConsoleItemSummary
        item={prItem}
        isActive={false}
        now={now}
        onSelect={onSelect}
      />,
    );
    fireEvent.click(getByRole('button'));
    expect(onSelect).toHaveBeenCalledWith(prItem);
  });

  it.each([
    ['mouse enter', (button: HTMLElement) => fireEvent.mouseEnter(button)],
    ['pointer down', (button: HTMLElement) => fireEvent.pointerDown(button)],
  ])('warms stored videos on %s', (_, trigger) => {
    const { getByRole } = render(
      <ConsoleItemSummary
        item={prItem}
        isActive={false}
        now={now}
        onSelect={() => {}}
      />,
    );

    trigger(getByRole('button'));

    expect(warmStoredConsoleItemVideos).toHaveBeenCalledWith(prItem.url);
  });

  it('logs a warm-up rejection without breaking the click', async () => {
    const warning = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const onSelect = jest.fn();
    jest
      .mocked(warmStoredConsoleItemVideos)
      .mockRejectedValueOnce(new Error('storage unavailable'));
    const { getByRole } = render(
      <ConsoleItemSummary
        item={prItem}
        isActive={false}
        now={now}
        onSelect={onSelect}
      />,
    );

    fireEvent.pointerDown(getByRole('button'));
    fireEvent.click(getByRole('button'));
    await Promise.resolve();

    expect(onSelect).toHaveBeenCalledWith(prItem);
    expect(warning).toHaveBeenCalledWith(
      `Failed to warm stored media for ${prItem.url}:`,
      expect.any(Error),
    );
    warning.mockRestore();
  });

  it('marks the active row', () => {
    const { getByRole } = render(
      <ConsoleItemSummary
        item={prItem}
        isActive
        now={now}
        onSelect={() => {}}
      />,
    );
    expect(getByRole('button')).toHaveAttribute('data-active', 'true');
  });

  it('renders the agent field in the agent block when agent is set', () => {
    const agentItem = { ...prItem, agent: 'developer' };
    const { getByText } = render(
      <ConsoleItemSummary
        item={agentItem}
        isActive={false}
        now={now}
        onSelect={() => {}}
      />,
    );
    expect(getByText('Agent')).toBeInTheDocument();
    expect(getByText('developer')).toBeInTheDocument();
  });

  it('renders the agent field when agent is set and no other fields are present', () => {
    const agentOnlyItem = {
      ...prItem,
      story: '',
      status: null,
      agent: 'developer',
      nextActionDate: null,
      nextActionHour: null,
      dependedIssueUrls: [],
    };
    const { getByText } = render(
      <ConsoleItemSummary
        item={agentOnlyItem}
        isActive={false}
        now={now}
        onSelect={() => {}}
      />,
    );
    expect(getByText('Agent')).toBeInTheDocument();
    expect(getByText('developer')).toBeInTheDocument();
  });

  it('omits the agent field when agent is null', () => {
    const noAgentItem = { ...prItem, agent: null };
    const { queryByText } = render(
      <ConsoleItemSummary
        item={noAgentItem}
        isActive={false}
        now={now}
        onSelect={() => {}}
      />,
    );
    expect(queryByText('Agent')).not.toBeInTheDocument();
  });

  it('applies the Project V2 status color from statusOptions to the status badge', () => {
    const awaitingWorkspaceItem = {
      ...prItem,
      status: 'Awaiting Workspace',
    };
    const { getByText } = render(
      <ConsoleItemSummary
        item={awaitingWorkspaceItem}
        isActive={false}
        now={now}
        statusOptions={consoleStatusOptionsFixture}
        onSelect={() => {}}
      />,
    );
    const badge = getByText('Awaiting Workspace');
    expect(badge.style.backgroundColor).toBe('rgba(56, 139, 253, 0.1)');
    expect(badge.style.color).toBe('rgb(56, 139, 253)');
  });

  it('applies gray color to the status badge when statusOptions is empty', () => {
    const { getByText } = render(
      <ConsoleItemSummary
        item={prItem}
        isActive={false}
        now={now}
        statusOptions={[]}
        onSelect={() => {}}
      />,
    );
    const badge = getByText(prItem.status as string);
    expect(badge.style.backgroundColor).toBe('rgba(110, 118, 129, 0.1)');
  });

  it('renders the PR/task icon inside the title element', () => {
    const { container } = render(
      <ConsoleItemSummary
        item={prItem}
        isActive={false}
        now={now}
        onSelect={() => {}}
      />,
    );
    expect(
      container.querySelector('.console-item-title .console-item-icon'),
    ).not.toBeNull();
  });

  it('renders status badge in sub row and agent in its own block separate from other fields', () => {
    const agentItem = { ...prItem, agent: 'developer' };
    const { container } = render(
      <ConsoleItemSummary
        item={agentItem}
        isActive={false}
        now={now}
        onSelect={() => {}}
      />,
    );
    const subBlock = container.querySelector('.console-item-sub');
    expect(subBlock?.textContent).toContain(agentItem.status as string);
    const statusAgentBlock = container.querySelector(
      '.console-item-status-agent',
    );
    expect(statusAgentBlock).not.toBeNull();
    expect(statusAgentBlock?.textContent).not.toContain('Status');
    expect(statusAgentBlock?.textContent).toContain('Agent');
    expect(statusAgentBlock?.textContent).toContain('developer');
    const fieldsBlock = container.querySelector('.console-item-fields');
    expect(fieldsBlock?.textContent).not.toContain('Status');
    expect(fieldsBlock?.textContent).not.toContain('Agent');
  });

  it('renders status badge in sub row and agent block when no other fields are present', () => {
    const agentOnlyItem = {
      ...prItem,
      story: '',
      status: 'Preparation',
      agent: 'developer',
      nextActionDate: null,
      nextActionHour: null,
      dependedIssueUrls: [],
    };
    const { container } = render(
      <ConsoleItemSummary
        item={agentOnlyItem}
        isActive={false}
        now={now}
        onSelect={() => {}}
      />,
    );
    const subBlock = container.querySelector('.console-item-sub');
    expect(subBlock?.textContent).toContain('Preparation');
    expect(
      container.querySelector('.console-item-status-agent'),
    ).not.toBeNull();
    expect(container.querySelector('.console-item-fields')).toBeNull();
  });

  it('renders status badge in sub row and omits agent block when agent is null', () => {
    const statusOnlyItem = {
      ...prItem,
      story: '',
      status: 'Preparation',
      agent: null,
      nextActionDate: null,
      nextActionHour: null,
      dependedIssueUrls: [],
    };
    const { container } = render(
      <ConsoleItemSummary
        item={statusOnlyItem}
        isActive={false}
        now={now}
        onSelect={() => {}}
      />,
    );
    const subBlock = container.querySelector('.console-item-sub');
    expect(subBlock?.textContent).toContain('Preparation');
    expect(container.querySelector('.console-item-status-agent')).toBeNull();
    expect(container.querySelector('.console-item-fields')).toBeNull();
  });
});
