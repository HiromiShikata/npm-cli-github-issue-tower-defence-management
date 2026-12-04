import {
  act,
  fireEvent,
  render,
  waitFor,
  within,
} from '@testing-library/react';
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

const ACME_FAILURE_PATTERN = /Failed to create the task/;
const createRequests: Record<string, unknown>[] = [];

const installFetch = (): void => {
  createRequests.length = 0;
  global.fetch = jest.fn(async (url: string, options?: { body?: string }) => {
    const listMatch = url.match(/\/projects\/([^/]+)\/([^/]+)\/list\.json/);
    if (listMatch !== null) {
      return {
        ok: true,
        status: 200,
        json: async () => SNAPSHOTS[listMatch[1]],
      };
    }
    if (url === '/api/projects') {
      return {
        ok: true,
        status: 200,
        json: async () => ({ pjcodes: ['acme', 'globex'] }),
      };
    }
    if (url === '/api/createissue') {
      const request = JSON.parse(options?.body ?? '{}');
      createRequests.push(request);
      if (request.pjcode === 'acme') {
        return {
          ok: false,
          status: 400,
          json: async () => ({
            ok: false,
            error: 'Acme repository rejected the task',
          }),
        };
      }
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

describe('ConsolePage header create-task dialog failure after switching project', () => {
  beforeEach(() => {
    installFetch();
    localStorage.clear();
  });

  afterEach(() => {
    jest.restoreAllMocks();
    sessionStorage.clear();
  });

  it('keeps the failed draft and its project bound to the dialog when the viewed project changes while the dialog is open', async () => {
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
      const acmeDialog = await waitFor(() =>
        view.getByRole('dialog', { name: 'Create new task' }),
      );
      fireEvent.change(within(acmeDialog).getByLabelText('Title'), {
        target: { value: 'Shared title' },
      });
      fireEvent.click(
        within(acmeDialog).getByRole('button', { name: 'Create' }),
      );
      await act(async () => {
        await jest.advanceTimersByTimeAsync(60000);
      });
      await waitFor(() => {
        expect(createRequests.some((r) => r.pjcode === 'acme')).toBe(true);
      });
      const acmeActionId = createRequests[0]?.actionId;
      expect(typeof acmeActionId).toBe('string');
      await waitFor(() => {
        const acmeOpenDialog = view.getByRole('dialog', {
          name: 'Create new task',
        });
        expect(
          within(acmeOpenDialog).getByText(ACME_FAILURE_PATTERN),
        ).toBeInTheDocument();
      });

      switchProjectInSameSession('globex');
      await waitFor(() => {
        expect(view.getAllByText('Globex only story').length).toBeGreaterThan(
          0,
        );
      });
      const boundDialog = view.getByRole('dialog', {
        name: 'Create new task',
      });
      expect(
        within(boundDialog).getByText(ACME_FAILURE_PATTERN),
      ).toBeInTheDocument();
      expect(within(boundDialog).queryByText('Globex only story')).toBeNull();

      fireEvent.click(
        within(boundDialog).getByRole('button', { name: 'Create' }),
      );
      await act(async () => {
        await jest.advanceTimersByTimeAsync(10000);
      });

      const retryRequests = createRequests.filter(
        (request) => request.pjcode === 'acme',
      );
      expect(retryRequests.length).toBeGreaterThan(1);
      expect(
        createRequests.some((request) => request.pjcode === 'globex'),
      ).toBe(false);
      expect(retryRequests[retryRequests.length - 1]).toMatchObject({
        pjcode: 'acme',
        nameWithOwner: 'acme-org/acme-repo',
      });
      expect(retryRequests[retryRequests.length - 1]?.actionId).toBe(
        acmeActionId,
      );
    } finally {
      jest.useRealTimers();
    }
  });
});
