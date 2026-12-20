import {
  act,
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
import { ACTION_TOAST_DELAY_MS } from '../logic/actionToast';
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

const createIssueBodies = (fetchMock: jest.Mock): Record<string, unknown>[] =>
  fetchMock.mock.calls
    .filter(([url]: [string]) => url === '/api/createissue')
    .map(
      ([, init]: [string, { body?: string }]) =>
        JSON.parse(init.body ?? '{}') as Record<string, unknown>,
    );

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

const submitCreate = async (): Promise<void> => {
  jest.useFakeTimers();
  fireEvent.click(dialog().getByRole('button', { name: 'Create' }));
  await act(async () => {
    await jest.advanceTimersByTimeAsync(ACTION_TOAST_DELAY_MS + 100);
  });
};

const selectProject = (pjcode: string): void => {
  fireEvent.click(screen.getByRole('button', { name: 'Project' }));
  const menu = screen.getByRole('menu', { name: 'Select project' });
  fireEvent.click(
    within(menu).getByRole('menuitem', { name: new RegExp(`^${pjcode}`) }),
  );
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

describe('ConsolePage create task project switch', () => {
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

  it('offers every project of the project list in the header dialog, disabled ones labelled', async () => {
    installFetch();
    await openHeaderCreateDialog();

    fireEvent.click(dialog().getByRole('button', { name: 'Project' }));

    const menu = screen.getByRole('menu', { name: 'Select project' });
    expect(within(menu).getAllByRole('menuitem')).toHaveLength(3);
    expect(
      within(menu).getByRole('menuitem', { name: /gamma.*disabled/i }),
    ).toBeInTheDocument();
    expect(
      within(menu).getByRole('menuitem', { name: /^beta$/ }),
    ).toBeInTheDocument();
  });

  it('fetches the stories list.json of the selected project and shows its Story and Agent options', async () => {
    const fetchMock = installFetch();
    await openHeaderCreateDialog();
    expect(
      dialog().getByRole('button', { name: 'Acme story' }),
    ).toBeInTheDocument();
    fetchMock.mockClear();

    selectProject('beta');

    expect(
      await dialog().findByRole('button', { name: 'Beta story' }),
    ).toBeInTheDocument();
    expect(projectSyncCalls(fetchMock, 'beta').length).toBeGreaterThan(0);
    expect(
      dialog().getByRole('button', { name: 'beta-agent' }),
    ).toBeInTheDocument();
    expect(
      dialog().queryByRole('button', { name: 'Acme story' }),
    ).not.toBeInTheDocument();
    expect(
      dialog().queryByRole('button', { name: 'acme-agent' }),
    ).not.toBeInTheDocument();
    expect(dialog().getByRole('button', { name: 'Project' })).toHaveTextContent(
      'beta ▾',
    );
  });

  it('creates the task in the selected project with its pjcode and nameWithOwner while the board stays on the original project', async () => {
    const fetchMock = installFetch();
    await openHeaderCreateDialog();
    fireEvent.change(screen.getByLabelText('Title'), {
      target: { value: 'Task for beta' },
    });
    selectProject('beta');
    fireEvent.click(
      await dialog().findByRole('button', { name: 'Beta story' }),
    );
    fireEvent.click(dialog().getByRole('button', { name: 'beta-agent' }));

    await waitFor(() => {
      expect(dialog().getByRole('button', { name: 'Create' })).toBeEnabled();
    });
    await submitCreate();

    await waitFor(() => {
      expect(createIssueBodies(fetchMock)).toHaveLength(1);
    });
    expect(createIssueBodies(fetchMock)[0]).toEqual(
      expect.objectContaining({
        pjcode: 'beta',
        nameWithOwner: 'beta-owner/beta-repo',
        title: 'Task for beta',
        storyName: 'Beta story',
        agentOptionId: 'beta-ag1',
      }),
    );
    expect(window.location.pathname).toBe('/projects/acme/stories');
  });

  it('keeps the same-named story selected after the switch and sends it with the new project', async () => {
    const fetchMock = installFetch();
    await openHeaderCreateDialog();
    fireEvent.change(screen.getByLabelText('Title'), {
      target: { value: 'Shared story task' },
    });
    fireEvent.click(dialog().getByRole('button', { name: 'Shared story' }));

    selectProject('beta');

    await waitFor(() => {
      expect(
        dialog().getByRole('button', { name: 'Beta story' }),
      ).toBeInTheDocument();
      expect(
        dialog().getByRole('button', { name: 'Shared story' }),
      ).toHaveAttribute('aria-pressed', 'true');
    });
    await waitFor(() => {
      expect(dialog().getByRole('button', { name: 'Create' })).toBeEnabled();
    });
    await submitCreate();
    await waitFor(() => {
      expect(createIssueBodies(fetchMock)).toHaveLength(1);
    });
    expect(createIssueBodies(fetchMock)[0]).toEqual(
      expect.objectContaining({
        pjcode: 'beta',
        nameWithOwner: 'beta-owner/beta-repo',
        storyName: 'Shared story',
      }),
    );
  });

  it('clears a story that the selected project does not have', async () => {
    installFetch();
    await openHeaderCreateDialog();
    fireEvent.click(dialog().getByRole('button', { name: 'Acme story' }));

    selectProject('beta');

    await waitFor(() => {
      expect(
        dialog().getByRole('button', { name: 'Beta story' }),
      ).toBeInTheDocument();
    });
    expect(dialog().getByRole('button', { name: 'No story' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(
      dialog().getByRole('button', { name: 'Beta story' }),
    ).toHaveAttribute('aria-pressed', 'false');
  });

  it('keeps the typed Title and Body after the switch', async () => {
    installFetch();
    await openHeaderCreateDialog();
    fireEvent.change(screen.getByLabelText('Title'), {
      target: { value: 'Typed title' },
    });
    fireEvent.change(screen.getByLabelText('Body'), {
      target: { value: 'Typed body' },
    });

    selectProject('beta');

    await dialog().findByRole('button', { name: 'Beta story' });
    expect(screen.getByLabelText('Title')).toHaveValue('Typed title');
    expect(screen.getByLabelText('Body')).toHaveValue('Typed body');
  });

  it('uses the live displayed data without fetching when the displayed project is selected again', async () => {
    const fetchMock = installFetch();
    await openHeaderCreateDialog();
    selectProject('beta');
    await dialog().findByRole('button', { name: 'Beta story' });
    fetchMock.mockClear();

    selectProject('acme');

    expect(
      await dialog().findByRole('button', { name: 'Acme story' }),
    ).toBeInTheDocument();
    expect(projectSyncCalls(fetchMock, 'acme')).toHaveLength(0);
    expect(dialog().getByRole('button', { name: 'Project' })).toHaveTextContent(
      'acme ▾',
    );
  });

  it('creates the task in the displayed project after switching away and back', async () => {
    const fetchMock = installFetch();
    await openHeaderCreateDialog();
    fireEvent.change(screen.getByLabelText('Title'), {
      target: { value: 'Back home task' },
    });
    selectProject('beta');
    await dialog().findByRole('button', { name: 'Beta story' });
    selectProject('acme');
    await dialog().findByRole('button', { name: 'Acme story' });

    await waitFor(() => {
      expect(dialog().getByRole('button', { name: 'Create' })).toBeEnabled();
    });
    await submitCreate();

    await waitFor(() => {
      expect(createIssueBodies(fetchMock)).toHaveLength(1);
    });
    expect(createIssueBodies(fetchMock)[0]).toEqual(
      expect.objectContaining({
        pjcode: 'acme',
        nameWithOwner: 'acme-owner/acme-repo',
      }),
    );
  });

  it('shows an error and blocks Create when the selected project options cannot be loaded', async () => {
    const fetchMock = installFetch({ failBetaStories: true });
    await openHeaderCreateDialog();
    fireEvent.change(screen.getByLabelText('Title'), {
      target: { value: 'Doomed task' },
    });

    selectProject('beta');

    expect(await dialog().findByRole('alert')).toBeInTheDocument();
    expect(dialog().getByRole('button', { name: 'Create' })).toBeDisabled();
    fireEvent.click(dialog().getByRole('button', { name: 'Create' }));
    expect(createIssueBodies(fetchMock)).toHaveLength(0);
  });
});
