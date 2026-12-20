import { act, render, waitFor } from '@testing-library/react';
import { ConsolePage } from './ConsolePage';

const snapshotGeneratedAt = '2026-06-19T00:00:00.000Z';

const awaitingOwnerItem = {
  number: 912,
  title: 'Review release notes generator',
  projectItemId: 'PVTI_beta_prs',
  status: 'Awaiting Owner',
};

const listPayload = (pjcode: string, tab: string, itemCount: number) => ({
  pjcode,
  generatedAt: snapshotGeneratedAt,
  statusOptions: [{ id: 's1', name: 'Awaiting Owner', color: 'BLUE' }],
  agentOptions: [],
  storyOptions: [{ id: 'st1', name: 'TDPM Console port', color: 'BLUE' }],
  storyColors: { 'TDPM Console port': { color: 'BLUE' } },
  stories: [
    {
      storyName: 'TDPM Console port',
      storyOptionId: 'st1',
      color: 'BLUE',
      openItemCount: itemCount,
      storyViewUrl: null,
    },
  ],
  items: Array.from({ length: itemCount }, (_, index) => ({
    number: awaitingOwnerItem.number + index,
    title: `${awaitingOwnerItem.title} ${index}`,
    url: `https://github.com/o/r/${tab === 'prs' ? 'pull' : 'issues'}/${awaitingOwnerItem.number + index}`,
    repo: 'o/r',
    nameWithOwner: 'o/r',
    projectItemId: `${awaitingOwnerItem.projectItemId}_${index}`,
    itemId: `${awaitingOwnerItem.projectItemId}_${index}`,
    isPr: tab === 'prs',
    relatedOpenPullRequestUrls: [],
    story: 'TDPM Console port',
    status: awaitingOwnerItem.status,
    agent: undefined,
    nextActionDate: null,
    nextActionHour: null,
    dependedIssueUrls: [],
    labels: [],
    createdAt: '2026-06-17T00:00:00.000Z',
  })),
});

const renderBetaPrsWithHeldList = (release: Promise<void>): jest.Mock =>
  jest.fn(async (url: string) => {
    const listMatch = url.match(/\/projects\/([^/]+)\/([^/]+)\/list\.json/);
    if (listMatch !== null) {
      const [, pjcode, tab] = listMatch;
      if (pjcode === 'beta' && tab === 'prs') {
        await release;
      }
      return {
        ok: true,
        status: 200,
        json: async () =>
          listPayload(pjcode, tab, pjcode === 'beta' && tab === 'prs' ? 1 : 0),
      };
    }
    if (url === '/api/projects') {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          pjcodes: ['beta'],
          actionableCounts: {
            todoByHumanCounts: { beta: 0 },
            awaitingOwnerCounts: { beta: 1 },
          },
        }),
      };
    }
    return { ok: true, status: 200, json: async () => ({ body: '# body' }) };
  }) as unknown as jest.Mock;

const awaitingOwnerTab = (view: ReturnType<typeof render>): HTMLElement => {
  const label = view.getByText('Awaiting Owner', {
    selector: '.console-tab *',
  });
  const tab = label.closest('a');
  if (tab === null) {
    throw new Error('Awaiting Owner tab link not found');
  }
  return tab;
};

afterEach(() => {
  jest.restoreAllMocks();
  localStorage.clear();
  sessionStorage.clear();
  window.history.replaceState({}, '', '/');
});

test('a tab whose list is still loading shows a placeholder badge and busy state instead of a false zero, then its real count', async () => {
  let releaseList: () => void = () => {};
  const release = new Promise<void>((resolve) => {
    releaseList = resolve;
  });
  window.history.replaceState({}, '', '/projects/beta/prs');
  global.fetch = renderBetaPrsWithHeldList(release) as unknown as typeof fetch;

  const view = render(<ConsolePage />);

  await waitFor(() => {
    expect(awaitingOwnerTab(view)).toHaveAttribute('aria-busy', 'true');
  });
  const loadingTab = awaitingOwnerTab(view);
  expect(loadingTab.querySelector('.console-tab-badge')).toHaveTextContent('…');
  expect(loadingTab).not.toHaveTextContent('0');

  await act(async () => {
    releaseList();
  });

  await waitFor(() => {
    expect(awaitingOwnerTab(view)).not.toHaveAttribute('aria-busy');
  });
  expect(
    awaitingOwnerTab(view).querySelector('.console-tab-badge'),
  ).toHaveTextContent('1');
});
