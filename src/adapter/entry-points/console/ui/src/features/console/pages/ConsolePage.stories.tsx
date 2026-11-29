import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import { CONSOLE_ACTION_DELIVERY_STORAGE_KEY } from '../hooks/consoleActionDelivery';
import type { ConsoleOfflineQueuedAction } from '../hooks/useConsoleActionQueue';
import { ACTION_TOAST_DELAY_MS } from '../logic/actionToast';
import {
  CONSOLE_TABS,
  type ConsoleListItem,
  type ConsoleTabName,
} from '../logic/types';
import { ConsolePage } from './ConsolePage';

const projectCode = 'acme';
const BOARD_GENERATED_AT = '2026-06-19T00:00:00.000Z';

const pullRequestItem: ConsoleListItem = {
  number: 851,
  title: 'Add serveConsole subcommand under entry-points',
  url: 'https://github.com/o/r/pull/851',
  repo: 'o/r',
  nameWithOwner: 'o/r',
  projectItemId: 'PVTI_851',
  itemId: 'PVTI_851',
  isPr: true,
  relatedOpenPullRequestUrls: [],
  story: 'TDPM Console port',
  status: 'Awaiting Owner',
  agent: null,
  nextActionDate: null,
  nextActionHour: null,
  dependedIssueUrls: [],
  labels: [],
  createdAt: '2026-06-17T00:00:00.000Z',
};

const emptyTab = {
  items: [],
  generatedAt: BOARD_GENERATED_AT,
  statusOptions: [],
  agentOptions: [],
  storyOptions: [],
  storyColors: {},
  stories: [],
  defaultNameWithOwner: null,
  storyOrder: [],
  timerEndsAt: null,
  timerTotalSeconds: null,
};

const prsTab = {
  ...emptyTab,
  items: [pullRequestItem],
  statusOptions: [
    { id: 'status-aw', name: 'Awaiting Workspace', color: 'BLUE' },
  ],
  storyOptions: [
    { id: 'story-console', name: 'TDPM Console port', color: 'BLUE' },
  ],
  storyColors: { 'TDPM Console port': { color: 'BLUE' } },
  defaultNameWithOwner: 'o/r',
};

const listPayloadByTab: Record<ConsoleTabName, unknown> = {
  'workflow-blocker': { pjcode: projectCode, ...emptyTab },
  prs: { pjcode: projectCode, ...prsTab },
  'failed-preparation': { pjcode: projectCode, ...emptyTab },
  'todo-by-human': { pjcode: projectCode, ...emptyTab },
  queued: { pjcode: projectCode, ...emptyTab },
  stories: { pjcode: projectCode, ...emptyTab },
};

const detailPayloadByPath: Record<string, unknown> = {
  '/api/itembody': {
    body: 'Adds the serveConsole subcommand under entry-points.',
  },
  '/api/issuetitle': {
    state: 'open',
    merged: false,
    isPullRequest: true,
    title: pullRequestItem.title,
    stateReason: '',
  },
  '/api/comments': { comments: [] },
  '/api/prfiles': { files: [] },
  '/api/prcommits': { commits: [] },
  '/api/pullrequeststatus': {},
  '/api/relatedprs': { relatedPrs: [] },
};

const DETAIL_PATHS = Object.keys(detailPayloadByPath);

const jsonResponse = (payload: unknown): Response =>
  new Response(JSON.stringify(payload), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });

const routeOf = (pathname: string): void => {
  window.history.replaceState({}, '', pathname);
};

const storybookPath = (): string =>
  `${window.location.pathname}${window.location.search}`;

// Seeds the browser copy the way the app writes it while online: one list per
// tab and one detail per listed item. Offline stories then read only from it.
const seedLocalCopy = async (): Promise<void> => {
  const lists = await caches.open('console-list-v1');
  for (const tab of CONSOLE_TABS) {
    await lists.put(
      `/projects/${projectCode}/${tab.name}/list.json`,
      jsonResponse(listPayloadByTab[tab.name]),
    );
  }
  const details = await caches.open('console-api-v1');
  for (const item of prsTab.items) {
    for (const path of DETAIL_PATHS) {
      await details.put(
        `${path}?url=${encodeURIComponent(item.url)}`,
        jsonResponse(detailPayloadByPath[path]),
      );
    }
  }
};

const clearLocalCopy = async (): Promise<void> => {
  await caches.delete('console-list-v1');
  await caches.delete('console-api-v1');
};

const onlineFetch = (): typeof fetch => {
  const originalFetch = window.fetch;
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(
      String(input instanceof Request ? input.url : input),
      window.location.href,
    );
    if (url.pathname === '/api/projects') {
      return jsonResponse({ pjcodes: [projectCode] });
    }
    const listMatch = url.pathname.match(
      /^\/projects\/[^/]+\/([^/]+)\/list\.json$/,
    );
    if (listMatch !== null) {
      const tab = listMatch[1] as ConsoleTabName;
      return jsonResponse(
        listPayloadByTab[tab] ?? { pjcode: projectCode, ...emptyTab },
      );
    }
    if (DETAIL_PATHS.includes(url.pathname)) {
      return jsonResponse(detailPayloadByPath[url.pathname]);
    }
    return originalFetch(input, init);
  }) as typeof fetch;
};

const offlineFetch = (): typeof fetch =>
  (async () => {
    throw new TypeError('Failed to fetch');
  }) as typeof fetch;

const queuedAction = (
  id: string,
  message: string,
  overrides: Partial<ConsoleOfflineQueuedAction> = {},
): ConsoleOfflineQueuedAction => ({
  id,
  actionId: id,
  message,
  color: 'green',
  enqueuedAt: Date.parse('2026-06-19T00:00:00.000Z'),
  itemUrl: pullRequestItem.url,
  projectItemId: pullRequestItem.projectItemId,
  itemNumber: pullRequestItem.number,
  repo: pullRequestItem.repo,
  nameWithOwner: pullRequestItem.nameWithOwner,
  isPr: true,
  apiPath: '/api/comment',
  requestBody: {
    pjcode: projectCode,
    url: pullRequestItem.url,
    body: message,
    actionId: id,
  },
  ...overrides,
});

const storyState = (
  state: 'online' | 'offline-local-copy' | 'offline-with-queue' | 'failed',
  activeTab: ConsoleTabName,
) => ({
  beforeEach: async () => {
    const originalFetch = window.fetch;
    const original = storybookPath();
    window.localStorage.clear();
    await clearLocalCopy();
    if (state !== 'online') {
      await seedLocalCopy();
    }
    if (state === 'offline-with-queue') {
      window.localStorage.setItem(
        CONSOLE_ACTION_DELIVERY_STORAGE_KEY,
        JSON.stringify([
          queuedAction('q1', 'Commented "first handoff"'),
          queuedAction('q2', 'Commented "second handoff"'),
        ]),
      );
    }
    if (state === 'failed') {
      window.localStorage.setItem(
        CONSOLE_ACTION_DELIVERY_STORAGE_KEY,
        JSON.stringify([
          queuedAction('f1', 'Commented "ok"', {
            failedReason: '422 Validation Failed',
          }),
        ]),
      );
    }
    window.fetch =
      state === 'online' || state === 'failed' ? onlineFetch() : offlineFetch();
    routeOf(`/projects/${projectCode}/${activeTab}`);
    return () => {
      window.fetch = originalFetch;
      window.localStorage.clear();
      routeOf(original);
    };
  },
});

const meta: Meta<typeof ConsolePage> = {
  title: 'Console/ConsolePage',
  component: ConsolePage,
  parameters: { layout: 'fullscreen' },
};

export default meta;
type Story = StoryObj<typeof ConsolePage>;

export const BoardOnline: Story = {
  beforeEach: storyState('online', 'prs').beforeEach,
};

export const BoardOfflineFromLocalCopy: Story = {
  beforeEach: storyState('offline-local-copy', 'prs').beforeEach,
};

export const BoardOfflineWithQueuedBar: Story = {
  beforeEach: storyState('offline-with-queue', 'prs').beforeEach,
};

export const BoardOfflineWithQueuedBarExpanded: Story = {
  beforeEach: storyState('offline-with-queue', 'prs').beforeEach,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const toggle = await canvas.findByRole(
      'button',
      { name: /queued/ },
      { timeout: ACTION_TOAST_DELAY_MS * 4 },
    );
    await userEvent.click(toggle);
    await waitFor(() =>
      expect(
        canvasElement.querySelectorAll('.console-offline-bar-row'),
      ).toHaveLength(2),
    );
  },
};

export const BoardWithFailedSubmit: Story = {
  beforeEach: storyState('failed', 'prs').beforeEach,
};
