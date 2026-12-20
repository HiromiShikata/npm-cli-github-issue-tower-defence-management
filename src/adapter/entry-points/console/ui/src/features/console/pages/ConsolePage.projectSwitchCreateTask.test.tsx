import {
  act,
  fireEvent,
  render,
  waitFor,
  within,
} from '@testing-library/react';
import { createConsoleOfflineStore } from '../lib/consoleOfflineStore';
import { ConsolePage } from './ConsolePage';

const listSnapshotFor = (
  pjcode: string,
  storyName: string,
  nameWithOwner: string,
  generatedAt: string,
) => ({
  pjcode,
  generatedAt,
  statusOptions: [{ id: 's1', name: 'Awaiting Workspace', color: 'BLUE' }],
  agentOptions: [{ id: 'ag1', name: 'developer', color: 'GRAY' }],
  storyOptions: [{ id: `st-${pjcode}`, name: storyName, color: 'BLUE' }],
  storyColors: { [storyName]: { color: 'BLUE' } },
  stories: [
    {
      storyName,
      storyOptionId: `st-${pjcode}`,
      color: 'BLUE',
      openItemCount: 1,
      storyViewUrl: null,
    },
  ],
  items: [],
  defaultNameWithOwner: nameWithOwner,
  fromCache: false,
});

const SNAPSHOTS: Record<string, ReturnType<typeof listSnapshotFor>> = {
  acme: listSnapshotFor(
    'acme',
    'Acme only story',
    'acme-org/acme-repo',
    '2026-12-04T00:00:01.000Z',
  ),
  globex: listSnapshotFor(
    'globex',
    'Globex only story',
    'globex-org/globex-repo',
    '2026-12-04T00:00:01.000Z',
  ),
};

const createRequests: Record<string, unknown>[] = [];

const installFetch = (): void => {
  createRequests.length = 0;
  global.fetch = jest.fn(async (url: string, options?: { body?: string }) => {
    const listMatch = url.match(/\/projects\/([^/]+)\/([^/]+)\/list\.json/);
    if (listMatch !== null) {
      const snapshot = SNAPSHOTS[listMatch[1]];
      return {
        ok: true,
        status: 200,
        json: async () => snapshot,
      };
    }
    if (url === '/api/projects') {
      return {
        ok: true,
        status: 200,
        json: async () => ({ pjcodes: ['acme', 'globex'] }),
      };
    }
    if (url === '/api/addstory') {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          stories: [
            {
              id: 'st-acme',
              name: 'Acme only story',
              color: 'BLUE',
              description: '',
            },
            {
              id: 'st-acme-added',
              name: 'Acme added story',
              color: 'RED',
              description: '',
            },
          ],
        }),
      };
    }
    if (url === '/api/createissue') {
      createRequests.push(JSON.parse(options?.body ?? '{}'));
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          issueUrl: 'https://github.com/globex-org/globex-repo/issues/1',
        }),
      };
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({ body: '# body' }),
    };
  }) as unknown as typeof fetch;
};

const switchProjectInSameSession = (pjcode: string): void => {
  window.history.pushState({}, '', `/projects/${pjcode}/stories?k=token`);
  window.dispatchEvent(new PopStateEvent('popstate'));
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

describe('ConsolePage create-task dialog after switching project in one session', () => {
  beforeEach(() => {
    installFetch();
    localStorage.clear();
  });

  afterEach(() => {
    jest.restoreAllMocks();
    sessionStorage.clear();
  });

  it('lists the newly viewed project stories and creates the task in that project repository', async () => {
    localStorage.setItem(
      'tdpm-timer-settings',
      JSON.stringify({
        timerMode: true,
        projectMinutes: { acme: 30, globex: 30 },
      }),
    );
    jest.useFakeTimers();
    try {
      window.history.replaceState({}, '', '/projects/acme/stories?k=token');
      const view = render(<ConsolePage />);
      await waitFor(() => {
        expect(
          view.getByRole('button', { name: 'Create new task' }),
        ).toBeEnabled();
      });

      switchProjectInSameSession('globex');
      await waitFor(() => {
        expect(view.getByText('Globex only story')).toBeInTheDocument();
      });

      fireEvent.click(view.getByRole('button', { name: 'Create new task' }));
      const dialog = await waitFor(() =>
        view.getByRole('dialog', { name: 'Create new task' }),
      );
      expect(within(dialog).queryByText('Acme only story')).toBeNull();
      expect(within(dialog).getByText('Globex only story')).toBeInTheDocument();

      fireEvent.change(within(dialog).getByLabelText('Title'), {
        target: { value: 'Task for the globex project' },
      });
      fireEvent.click(within(dialog).getByRole('button', { name: 'Create' }));
      await act(async () => {
        await jest.advanceTimersByTimeAsync(10000);
      });

      expect(createRequests).toHaveLength(1);
      expect(createRequests[0]).toMatchObject({
        pjcode: 'globex',
        nameWithOwner: 'globex-org/globex-repo',
      });
    } finally {
      jest.useRealTimers();
    }
  });

  it('creates the task in the project the dialog was opened for, and keeps its stories, when the page switches project while the dialog is open', async () => {
    localStorage.setItem(
      'tdpm-timer-settings',
      JSON.stringify({
        timerMode: true,
        projectMinutes: { acme: 30, globex: 30 },
      }),
    );
    jest.useFakeTimers();
    try {
      window.history.replaceState({}, '', '/projects/acme/stories?k=token');
      const view = render(<ConsolePage />);
      await waitFor(() => {
        expect(
          view.getByRole('button', { name: 'Create new task' }),
        ).toBeEnabled();
      });

      fireEvent.click(view.getByRole('button', { name: 'Create new task' }));
      const dialog = await waitFor(() =>
        view.getByRole('dialog', { name: 'Create new task' }),
      );
      expect(within(dialog).getByText('Acme only story')).toBeInTheDocument();

      switchProjectInSameSession('globex');
      await waitFor(() => {
        expect(view.getAllByText('Globex only story').length).toBeGreaterThan(
          0,
        );
      });

      fireEvent.change(within(dialog).getByLabelText('Title'), {
        target: { value: 'Task submitted after the switch' },
      });
      fireEvent.click(within(dialog).getByRole('button', { name: 'Create' }));
      await act(async () => {
        await jest.advanceTimersByTimeAsync(10000);
      });

      expect(createRequests).toHaveLength(1);
      expect(createRequests[0]).toMatchObject({
        pjcode: 'acme',
        nameWithOwner: 'acme-org/acme-repo',
      });
    } finally {
      jest.useRealTimers();
    }
  });

  it('does not show the stories written on the previous project after switching project in the same session', async () => {
    jest.useFakeTimers();
    try {
      window.history.replaceState({}, '', '/projects/acme/stories?k=token');
      const view = render(<ConsolePage />);
      await waitFor(() => {
        expect(view.getByRole('button', { name: 'Add story' })).toBeEnabled();
      });

      fireEvent.click(view.getByRole('button', { name: 'Add story' }));
      fireEvent.change(view.getByPlaceholderText('Story name'), {
        target: { value: 'Acme added story' },
      });
      fireEvent.click(view.getByRole('button', { name: 'Create' }));
      await act(async () => {
        await jest.advanceTimersByTimeAsync(10);
      });
      expect(view.getAllByText('Acme added story').length).toBeGreaterThan(0);

      switchProjectInSameSession('globex');
      await waitFor(() => {
        expect(view.getAllByText('Globex only story').length).toBeGreaterThan(
          0,
        );
      });
      expect(view.queryByText('Acme added story')).toBeNull();
      expect(view.queryByText('Acme only story')).toBeNull();

      fireEvent.click(view.getByRole('button', { name: 'Create new task' }));
      const dialog = await waitFor(() =>
        view.getByRole('dialog', { name: 'Create new task' }),
      );
      expect(within(dialog).queryByText('Acme added story')).toBeNull();
      expect(within(dialog).queryByText('Acme only story')).toBeNull();
      expect(within(dialog).getByText('Globex only story')).toBeInTheDocument();

      fireEvent.change(within(dialog).getByLabelText('Title'), {
        target: { value: 'Task after the story write' },
      });
      fireEvent.click(within(dialog).getByRole('button', { name: 'Create' }));
      await act(async () => {
        await jest.advanceTimersByTimeAsync(10000);
      });

      expect(createRequests).toHaveLength(1);
      expect(createRequests[0]).toMatchObject({
        pjcode: 'globex',
        nameWithOwner: 'globex-org/globex-repo',
      });
    } finally {
      jest.useRealTimers();
    }
  });
});
