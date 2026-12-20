import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import {
  flushPersistedConsoleActions,
  savePersistedConsoleActions,
  whenPersistedWritesSettled,
} from '../hooks/consoleActionDelivery';
import { createConsoleOfflineStore } from '../lib/consoleOfflineStore';
import { ConsolePage } from './ConsolePage';

jest.mock('../lib/navigation', () => ({
  navigateReplace: jest.fn(),
  navigateAssign: jest.fn(),
  navigatePush: jest.fn(),
  navigateReplaceState: jest.fn(),
}));

jest.mock('../lib/attachmentBlobStore', () => {
  const stored = new Map<string, File[]>();
  return {
    attachmentBlobStore: {
      putAttachments: async (actionId: string, files: File[]) => {
        stored.set(actionId, files);
      },
      loadAttachments: async (actionId: string) => stored.get(actionId) ?? [],
      deleteAttachments: async (actionId: string) => {
        stored.delete(actionId);
      },
    },
  };
});

const STORIES_BY_PJCODE: Record<string, Record<string, unknown>> = {
  acme: {
    defaultNameWithOwner: 'acme-owner/acme-repo',
    agentOptions: [{ id: 'acme-ag1', name: 'acme-agent', color: 'GRAY' }],
    stories: [
      {
        storyName: 'Acme story',
        storyOptionId: 'acme-st1',
        color: 'BLUE',
        openItemCount: 1,
        storyViewUrl: null,
      },
      {
        storyName: 'Shared story',
        storyOptionId: 'acme-shared',
        color: 'BLUE',
        openItemCount: 1,
        storyViewUrl: null,
      },
    ],
  },
  beta: {
    defaultNameWithOwner: 'beta-owner/beta-repo',
    agentOptions: [{ id: 'beta-ag1', name: 'beta-agent', color: 'GRAY' }],
    stories: [
      {
        storyName: 'Beta story',
        storyOptionId: 'beta-st1',
        color: 'GREEN',
        openItemCount: 1,
        storyViewUrl: null,
      },
      {
        storyName: 'Shared story',
        storyOptionId: 'beta-shared',
        color: 'GREEN',
        openItemCount: 1,
        storyViewUrl: null,
      },
    ],
  },
};

type FetchOptions = {
  failBetaStories?: boolean;
};

const installFetch = (options: FetchOptions = {}): jest.Mock => {
  const fetchMock = jest.fn(async (url: string): Promise<unknown> => {
    const listMatch = url.match(/\/projects\/([^/]+)\/([^/]+)\/list\.json/);
    if (listMatch !== null) {
      const [, pjcode, tab] = listMatch;
      if (pjcode === 'beta' && tab === 'stories' && options.failBetaStories) {
        return { ok: false, status: 500, json: async () => ({}) };
      }
      const payload = tab === 'stories' ? STORIES_BY_PJCODE[pjcode] : {};
      return {
        ok: true,
        status: 200,
        json: async () => ({
          pjcode,
          generatedAt: '2026-06-19T00:00:00.000Z',
          statusOptions: [],
          agentOptions: [],
          storyOptions: [],
          storyColors: {},
          stories: [],
          items: [],
          defaultNameWithOwner: STORIES_BY_PJCODE[pjcode]?.defaultNameWithOwner,
          ...payload,
        }),
      };
    }
    if (url === '/api/projects') {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          pjcodes: ['acme', 'beta', 'gamma'],
          disabledPjcodes: ['gamma'],
        }),
      };
    }
    if (url === '/api/createissue') {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          issueUrl: 'https://github.com/example/repo/issues/99',
        }),
      };
    }
    return { ok: true, status: 200, json: async () => ({ body: '# body' }) };
  });
  global.fetch = fetchMock as unknown as typeof fetch;
  return fetchMock;
};

const projectSyncCalls = (fetchMock: jest.Mock, pjcode: string): string[] =>
  fetchMock.mock.calls
    .map(([url]: [string]) => url)
    .filter((url) => url.includes(`/projects/${pjcode}/`));

const openHeaderCreateDialog = async (): Promise<void> => {
  window.history.replaceState({}, '', '/projects/acme/stories?k=token');
  render(<ConsolePage />);
  await waitFor(() => {
    expect(
      screen.getByRole('button', { name: 'Create new task' }),
    ).toBeEnabled();
  });
  fireEvent.click(screen.getByRole('button', { name: 'Create new task' }));
  await waitFor(() => {
    expect(
      screen.getByRole('dialog', { name: 'Create new task' }),
    ).toBeInTheDocument();
  });
  await waitFor(() => {
    expect(screen.getByRole('button', { name: 'Project' })).toHaveTextContent(
      'acme ▾',
    );
  });
};

const dialog = () =>
  within(screen.getByRole('dialog', { name: 'Create new task' }));

const selectProject = (pjcode: string): void => {
  fireEvent.click(screen.getByRole('button', { name: 'Project' }));
  const menu = screen.getByRole('menu', { name: 'Select project' });
  fireEvent.click(
    within(menu).getByRole('menuitem', { name: new RegExp(`^${pjcode}`) }),
  );
};

const ACME_NEW_ISSUE_URL = 'https://github.com/acme-owner/acme-repo/issues/new';
const BETA_NEW_ISSUE_URL = 'https://github.com/beta-owner/beta-repo/issues/new';

const expectNewTabHref = async (expectedHref: string): Promise<void> => {
  await waitFor(() => {
    expect(dialog().getByRole('link', { name: 'New tab' })).toHaveAttribute(
      'href',
      expectedHref,
    );
  });
};

const resetConsoleOfflineStore = async (): Promise<void> => {
  const store = createConsoleOfflineStore(indexedDB);
  for (const pjcode of ['acme', 'beta', 'globex']) {
    await store.replaceSync({
      schemaVersion: 1,
      pjcode,
      syncedAt: '2026-06-19T00:00:00.000Z',
      revision: 1,
      sinceRevision: null,
      detailProjectItemIds: [],
      lists: {},
      details: [],
      completeness: { itemCount: 0, commentsCompleteCount: 0 },
    });
  }
};

beforeEach(async () => {
  await resetConsoleOfflineStore();
});

describe('ConsolePage create task dialog New tab link', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
  });

  afterEach(async () => {
    savePersistedConsoleActions([]);
    await whenPersistedWritesSettled();
    await flushPersistedConsoleActions();
    jest.useRealTimers();
    jest.restoreAllMocks();
    sessionStorage.clear();
  });

  it('opens the new issue page of the board project repository while the board project is selected', async () => {
    installFetch();
    await openHeaderCreateDialog();

    await expectNewTabHref(ACME_NEW_ISSUE_URL);
  });

  it('opens the new issue page of the repository of the project selected in the dialog', async () => {
    installFetch();
    await openHeaderCreateDialog();
    await expectNewTabHref(ACME_NEW_ISSUE_URL);

    selectProject('beta');
    await dialog().findByRole('button', { name: 'Beta story' });

    await expectNewTabHref(BETA_NEW_ISSUE_URL);
  });

  it('opens the new issue page of the board project repository again after switching back to the board project', async () => {
    installFetch();
    await openHeaderCreateDialog();

    selectProject('beta');
    await dialog().findByRole('button', { name: 'Beta story' });
    await expectNewTabHref(BETA_NEW_ISSUE_URL);

    selectProject('acme');
    await dialog().findByRole('button', { name: 'Acme story' });

    await expectNewTabHref(ACME_NEW_ISSUE_URL);
  });

  it('shows no New tab link while the selected project options are loading and points it at that project once loaded', async () => {
    installFetch();
    const delegate = global.fetch;
    let releaseBetaStories: () => void = () => undefined;
    const betaStoriesGate = new Promise<void>((resolve) => {
      releaseBetaStories = resolve;
    });
    const gatedFetch = jest.fn(async (url: string, init?: RequestInit) => {
      if (url.includes('/projects/beta/')) {
        await betaStoriesGate;
      }
      return delegate(url, init);
    });
    global.fetch = gatedFetch as unknown as typeof fetch;
    await openHeaderCreateDialog();
    await expectNewTabHref(ACME_NEW_ISSUE_URL);

    selectProject('beta');

    await waitFor(() => {
      expect(
        dialog().queryByRole('link', { name: 'New tab' }),
      ).not.toBeInTheDocument();
    });
    releaseBetaStories();

    await dialog().findByRole('button', { name: 'Beta story' });
    await expectNewTabHref(BETA_NEW_ISSUE_URL);
  });

  it('shows no New tab link after the selected project options failed to load', async () => {
    const fetchMock = installFetch({ failBetaStories: true });
    await openHeaderCreateDialog();
    await expectNewTabHref(ACME_NEW_ISSUE_URL);

    selectProject('beta');

    await waitFor(() => {
      expect(projectSyncCalls(fetchMock, 'beta').length).toBeGreaterThan(0);
    });
    await waitFor(() => {
      expect(
        dialog().queryByRole('link', { name: 'New tab' }),
      ).not.toBeInTheDocument();
    });
    expect(
      document.querySelector(`a[href="${ACME_NEW_ISSUE_URL}"]`),
    ).toBeNull();
  });
});
