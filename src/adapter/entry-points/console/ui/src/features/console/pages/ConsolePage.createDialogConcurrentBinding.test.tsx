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
) => ({
  pjcode,
  generatedAt: '2026-12-04T00:00:01.000Z',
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
  acme: listSnapshotFor('acme', 'Acme only story', 'acme-org/acme-repo'),
  globex: listSnapshotFor(
    'globex',
    'Globex only story',
    'globex-org/globex-repo',
  ),
};

const FAILURE_PATTERN = /Failed to create the task/;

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
        json: async () => ({
          pjcodes: ['acme', 'globex'],
          fleetTaskCreateUrl:
            'https://github.com/fleet-org/fleet-repo/issues/new',
        }),
      };
    }
    if (url === '/api/createissue') {
      createRequests.push(JSON.parse(options?.body ?? '{}'));
      return {
        ok: false,
        status: 500,
        json: async () => ({
          ok: false,
          error: 'Failed to create the task. Please try again.',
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

describe('ConsolePage concurrent create-task dialogs keep their own project binding', () => {
  beforeEach(() => {
    installFetch();
    localStorage.clear();
  });

  afterEach(() => {
    jest.restoreAllMocks();
    sessionStorage.clear();
  });

  it('does not rebind an open header dialog to another project when a fleet task created for that other project fails', async () => {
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
      const headerDialog = await waitFor(() =>
        view.getByRole('dialog', { name: 'Create new task' }),
      );
      fireEvent.change(within(headerDialog).getByLabelText('Title'), {
        target: { value: 'Header title kept for acme' },
      });

      switchProjectInSameSession('globex');
      await waitFor(() => {
        expect(view.getAllByText('Globex only story').length).toBeGreaterThan(
          0,
        );
      });

      fireEvent.click(view.getByRole('button', { name: 'Create fleet task' }));
      await waitFor(() => {
        expect(
          document.querySelector('.console-fleet-task-create-dialog-container'),
        ).not.toBeNull();
      });
      const fleetContainer = document.querySelector(
        '.console-fleet-task-create-dialog-container',
      ) as HTMLElement;
      fireEvent.click(
        within(fleetContainer).getByRole('button', { name: 'Project' }),
      );
      fireEvent.change(within(fleetContainer).getByLabelText('Title'), {
        target: { value: 'Fleet title for globex' },
      });
      fireEvent.click(
        within(fleetContainer).getByRole('button', { name: 'Create' }),
      );
      await act(async () => {
        await jest.advanceTimersByTimeAsync(60000);
      });

      const globexRequests = createRequests.filter(
        (request) => request.pjcode === 'globex',
      );
      expect(globexRequests.length).toBeGreaterThan(0);
      expect(createRequests.every((request) => request.pjcode !== 'acme')).toBe(
        true,
      );

      const openHeader = Array.from(
        document.querySelectorAll<HTMLElement>('[role="dialog"]'),
      ).find(
        (dialog) =>
          dialog.querySelector<HTMLInputElement>('[aria-label="Title"]')
            ?.value === 'Header title kept for acme',
      );
      expect(openHeader).toBeDefined();
      const header = within(openHeader as HTMLElement);
      expect(header.getByText('Acme only story')).toBeInTheDocument();
      expect(header.queryByText('Globex only story')).toBeNull();
      expect(header.queryByText(FAILURE_PATTERN)).toBeNull();
    } finally {
      jest.useRealTimers();
    }
  });
});
