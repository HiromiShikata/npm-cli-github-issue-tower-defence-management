import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { ItemTabList as ItemTabListModel } from '../../domain/itemTabList';
import { ItemTabList } from './ItemTabList';

const list: ItemTabListModel = {
  groups: [
    {
      storyOptionId: 'story-a',
      storyName: 'Alpha',
      storyColor: 'BLUE',
      rows: [
        {
          projectItemId: 'item-a',
          kind: 'PullRequest',
          number: 42,
          title: 'Improve offline sync',
          repositoryName: 'example/project-a',
          openedRelative: '2 hours ago',
          openedFull: '2026/12/24 10:00',
          status: 'Awaiting Owner',
          statusColor: 'YELLOW',
          agent: 'agent-a',
          agentColor: 'PURPLE',
          nextActionDate: '2026-12-25',
          nextActionHour: 9,
          dependedIssueUrls: ['https://github.com/example/project-a/issues/1'],
          executiveSummary: 'Summary',
        },
      ],
    },
  ],
  agentOptions: [{ name: 'agent-a', count: 1 }],
  selectedAgent: null,
  okAndAwaitingWorkspaceColor: 'GREEN',
};

describe('ItemTabList', () => {
  it('renders the V1-equivalent story, row fields, and action controls', () => {
    const markup = renderToStaticMarkup(
      <ItemTabList
        tabName="Awaiting Owner"
        list={list}
        showSummaryAndAction
        onAgentFilterChange={vi.fn()}
        onItemSelect={vi.fn()}
        onOkAndAwaitingWorkspace={vi.fn()}
      />,
    );
    expect(markup).toContain('data-testid="story-group"');
    expect(markup).toContain('Alpha');
    expect(markup).toContain('data-testid="item-row"');
    expect(markup).toContain('aria-label="prOpen"');
    expect(markup).toContain('Improve offline sync');
    expect(markup).toContain('#42');
    expect(markup).toContain('example/project-a');
    expect(markup).toContain('opened 2 hours ago');
    expect(markup).toContain('Next Action Date');
    expect(markup).toContain('Depended Issue URL');
    expect(markup).toContain('Filter by agent');
    expect(markup).toContain('ok &amp; Awaiting Workspace');
    expect(markup).toContain('Summary');
  });

  it('renders queued rows as one-line rows and empty lists as No items', () => {
    const queued = renderToStaticMarkup(
      <ItemTabList
        tabName="Queued"
        list={list}
        showSummaryAndAction={false}
        onAgentFilterChange={vi.fn()}
        onItemSelect={vi.fn()}
        onOkAndAwaitingWorkspace={vi.fn()}
      />,
    );
    expect(queued).not.toContain('Next Action Date');
    expect(queued).not.toContain('Summary');
    const empty = renderToStaticMarkup(
      <ItemTabList
        tabName="Todo by human"
        list={{
          ...list,
          groups: [],
          agentOptions: [],
          okAndAwaitingWorkspaceColor: null,
        }}
        showSummaryAndAction
        onAgentFilterChange={vi.fn()}
        onItemSelect={vi.fn()}
        onOkAndAwaitingWorkspace={vi.fn()}
      />,
    );
    expect(empty).toContain('No items');
  });
});
