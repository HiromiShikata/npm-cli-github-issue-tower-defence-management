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
  agentName: string,
  nameWithOwner: string,
) => ({
  pjcode,
  generatedAt: '2026-12-04T00:00:01.000Z',
  statusOptions: [{ id: 's1', name: 'Awaiting Workspace', color: 'BLUE' }],
  agentOptions: [{ id: `ag-${pjcode}`, name: agentName, color: 'GRAY' }],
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
    'acme-agent',
    'acme-org/acme-repo',
  ),
  globex: listSnapshotFor(
    'globex',
    'Globex only story',
    'globex-agent',
    'globex-org/globex-repo',
  ),
};

const createRequests: Record<string, unknown>[] = [];
const requestedUrls: string[] = [];
let failCreates = false;
const failingListPjcodes = new Set<string>();
const nullNameWithOwnerPjcodes = new Set<string>();
const agentNameOverrides: Record<string, string> = {};
const NAME_WITH_OWNER_BY_PJCODE: Record<string, string> = {
  acme: 'acme-org/acme-repo',
  globex: 'globex-org/globex-repo',
};
let projectsPayload: Record<string, unknown> = {
  pjcodes: ['acme', 'globex'],
  nameWithOwnerByPjcode: NAME_WITH_OWNER_BY_PJCODE,
};

const installFetch = (): void => {
  createRequests.length = 0;
  requestedUrls.length = 0;
  failCreates = false;
  failingListPjcodes.clear();
  nullNameWithOwnerPjcodes.clear();
  for (const key of Object.keys(agentNameOverrides)) {
    delete agentNameOverrides[key];
  }
  projectsPayload = {
    pjcodes: ['acme', 'globex'],
    nameWithOwnerByPjcode: NAME_WITH_OWNER_BY_PJCODE,
  };
  global.fetch = jest.fn(async (url: string, options?: { body?: string }) => {
    requestedUrls.push(url);
    const listMatch = url.match(/\/projects\/([^/]+)\/([^/]+)\/list\.json/);
    if (listMatch !== null) {
      const listedPjcode = listMatch[1];
      if (listMatch[2] === 'stories' && failingListPjcodes.has(listedPjcode)) {
        return {
          ok: false,
          status: 500,
          json: async () => ({ ok: false, error: 'stories list unavailable' }),
        };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ...SNAPSHOTS[listedPjcode],
          ...(agentNameOverrides[listedPjcode] !== undefined
            ? {
                agentOptions: [
                  {
                    id: `ag-${listedPjcode}`,
                    name: agentNameOverrides[listedPjcode],
                    color: 'GRAY',
                  },
                ],
              }
            : {}),
          ...(nullNameWithOwnerPjcodes.has(listedPjcode)
            ? { defaultNameWithOwner: null }
            : {}),
        }),
      };
    }
    if (url === '/api/projects') {
      return {
        ok: true,
        status: 200,
        json: async () => projectsPayload,
      };
    }
    if (url === '/api/createissue') {
      createRequests.push(JSON.parse(options?.body ?? '{}'));
      if (failCreates) {
        return {
          ok: false,
          status: 500,
          json: async () => ({
            ok: false,
            issueCreated: false,
            error: 'Failed to create the task. Please try again.',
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

const findButtonByText = (
  scope: HTMLElement,
  text: string,
): HTMLElement | undefined =>
  within(scope)
    .queryAllByRole('button')
    .find((button) => button.textContent?.trim() === text);

const chooseTargetProject = (dialog: HTMLElement, pjcode: string): void => {
  const current = Array.from(dialog.querySelectorAll('button')).find((button) =>
    /▾$/.test(button.textContent?.trim() ?? ''),
  );
  if (current === undefined) {
    throw new Error('Target project dropdown button not found');
  }
  fireEvent.click(current);
  const option = Array.from(
    document.querySelectorAll<HTMLButtonElement>(
      '.console-tab-pjname-dropdown .console-tab-pjname-option',
    ),
  ).find((candidate) =>
    (candidate.textContent ?? '').trim().startsWith(pjcode),
  );
  if (option === undefined) {
    throw new Error(`No project option for ${pjcode}`);
  }
  fireEvent.click(option);
};

const renderAcmeAndOpenDialog = async (): Promise<{
  view: ReturnType<typeof render>;
  dialog: HTMLElement;
}> => {
  window.history.replaceState({}, '', '/projects/acme/stories?k=token');
  const view = render(<ConsolePage />);
  await waitFor(() => {
    expect(view.getByRole('button', { name: 'Create new task' })).toBeEnabled();
  });
  fireEvent.click(view.getByRole('button', { name: 'Create new task' }));
  const dialog = await waitFor(() =>
    view.getByRole('dialog', { name: 'Create new task' }),
  );
  return { view, dialog };
};

const submitAndFlush = async (dialog: HTMLElement): Promise<void> => {
  fireEvent.click(within(dialog).getByRole('button', { name: 'Create' }));
  await act(async () => {
    await jest.advanceTimersByTimeAsync(10000);
  });
};

describe('ConsolePage create-task dialog target project', () => {
  beforeEach(() => {
    installFetch();
    localStorage.clear();
    localStorage.setItem(
      'tdpm-timer-settings',
      JSON.stringify({
        timerMode: true,
        projectMinutes: { acme: 30, globex: 30 },
      }),
    );
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
    sessionStorage.clear();
  });

  it('starts with the displayed project as the target and lists the displayed project options', async () => {
    const { dialog } = await renderAcmeAndOpenDialog();
    expect(findButtonByText(dialog, 'acme ▾')).toBeDefined();
    expect(within(dialog).getByText('Acme only story')).toBeInTheDocument();
    expect(within(dialog).getByText('acme-agent')).toBeInTheDocument();
  });

  it('lists every console project in the dropdown with the displayed project active', async () => {
    const { dialog } = await renderAcmeAndOpenDialog();
    fireEvent.click(findButtonByText(dialog, 'acme ▾') as HTMLElement);
    const options = Array.from(
      document.querySelectorAll<HTMLButtonElement>(
        '.console-tab-pjname-dropdown .console-tab-pjname-option',
      ),
    );
    expect(options.map((o) => (o.textContent ?? '').trim())).toEqual([
      'acme',
      'globex',
    ]);
    expect(options[0]).toHaveAttribute('data-active', 'true');
  });

  it('loads the chosen project stories list and shows its Story and Agent options in the dialog', async () => {
    const { dialog } = await renderAcmeAndOpenDialog();
    chooseTargetProject(dialog, 'globex');
    await waitFor(() => {
      expect(within(dialog).getByText('Globex only story')).toBeInTheDocument();
    });
    expect(
      requestedUrls.some((url) =>
        /\/projects\/globex\/stories\/list\.json/.test(url),
      ),
    ).toBe(true);
    expect(within(dialog).queryByText('Acme only story')).toBeNull();
    expect(within(dialog).getByText('globex-agent')).toBeInTheDocument();
    expect(within(dialog).queryByText('acme-agent')).toBeNull();
    expect(findButtonByText(dialog, 'globex ▾')).toBeDefined();
  });

  it('keeps the typed Title and Body when the target project is switched', async () => {
    const { dialog } = await renderAcmeAndOpenDialog();
    fireEvent.change(within(dialog).getByLabelText('Title'), {
      target: { value: 'Typed before switching' },
    });
    fireEvent.change(within(dialog).getByLabelText('Body'), {
      target: { value: 'Body before switching' },
    });
    chooseTargetProject(dialog, 'globex');
    await waitFor(() => {
      expect(within(dialog).getByText('Globex only story')).toBeInTheDocument();
    });
    expect(within(dialog).getByLabelText('Title')).toHaveValue(
      'Typed before switching',
    );
    expect(within(dialog).getByLabelText('Body')).toHaveValue(
      'Body before switching',
    );
  });

  it('creates the task with the chosen pjcode and that project nameWithOwner and keeps the board on the displayed project', async () => {
    const { view, dialog } = await renderAcmeAndOpenDialog();
    fireEvent.change(within(dialog).getByLabelText('Title'), {
      target: { value: 'Task for globex from the acme board' },
    });
    chooseTargetProject(dialog, 'globex');
    await waitFor(() => {
      expect(within(dialog).getByText('Globex only story')).toBeInTheDocument();
    });
    fireEvent.click(
      within(dialog).getByRole('button', { name: /Globex only story/ }),
    );
    await submitAndFlush(dialog);

    expect(createRequests).toHaveLength(1);
    expect(createRequests[0]).toMatchObject({
      pjcode: 'globex',
      nameWithOwner: 'globex-org/globex-repo',
      title: 'Task for globex from the acme board',
      storyName: 'Globex only story',
    });
    await waitFor(() => {
      expect(
        view.queryByRole('dialog', { name: 'Create new task' }),
      ).toBeNull();
    });
    expect(window.location.pathname).toBe('/projects/acme/stories');
    expect(view.getAllByText('Acme only story').length).toBeGreaterThan(0);
    expect(view.queryByText('Globex only story')).toBeNull();
  });

  it('reopens with the retained values, the failure reason and the chosen project when the create request fails, and a retry targets the chosen project again', async () => {
    failCreates = true;
    const { view, dialog } = await renderAcmeAndOpenDialog();
    fireEvent.change(within(dialog).getByLabelText('Title'), {
      target: { value: 'Failing globex task' },
    });
    chooseTargetProject(dialog, 'globex');
    await waitFor(() => {
      expect(within(dialog).getByText('Globex only story')).toBeInTheDocument();
    });
    fireEvent.click(
      within(dialog).getByRole('button', { name: /Globex only story/ }),
    );
    await submitAndFlush(dialog);

    const reopened = await waitFor(() =>
      view.getByRole('dialog', { name: 'Create new task' }),
    );
    expect(within(reopened).getByLabelText('Title')).toHaveValue(
      'Failing globex task',
    );
    expect(within(reopened).getByRole('alert').textContent).toBe(
      'Failed to create the task. Please try again.',
    );
    expect(findButtonByText(reopened, 'globex ▾')).toBeDefined();
    expect(
      within(reopened).getByRole('button', { name: /Globex only story/ }),
    ).toHaveAttribute('aria-pressed', 'true');
    expect(createRequests.length).toBeGreaterThan(0);
    for (const request of createRequests) {
      expect(request).toMatchObject({
        pjcode: 'globex',
        nameWithOwner: 'globex-org/globex-repo',
      });
    }

    failCreates = false;
    createRequests.length = 0;
    await submitAndFlush(reopened);
    expect(createRequests).toHaveLength(1);
    expect(createRequests[0]).toMatchObject({
      pjcode: 'globex',
      nameWithOwner: 'globex-org/globex-repo',
      title: 'Failing globex task',
    });
  });

  it('restores the draft with the chosen project as target when Undo is clicked before the create request is sent', async () => {
    const { view, dialog } = await renderAcmeAndOpenDialog();
    fireEvent.change(within(dialog).getByLabelText('Title'), {
      target: { value: 'Undone globex task' },
    });
    chooseTargetProject(dialog, 'globex');
    await waitFor(() => {
      expect(within(dialog).getByText('Globex only story')).toBeInTheDocument();
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create' }));
    await act(async () => {
      await jest.advanceTimersByTimeAsync(100);
    });
    fireEvent.click(view.getByRole('button', { name: 'Undo' }));
    const restored = await waitFor(() =>
      view.getByRole('dialog', { name: 'Create new task' }),
    );
    expect(within(restored).getByLabelText('Title')).toHaveValue(
      'Undone globex task',
    );
    expect(findButtonByText(restored, 'globex ▾')).toBeDefined();
    expect(createRequests).toHaveLength(0);
  });

  it('creates the task in the displayed project when the target project is left unchanged', async () => {
    const { dialog } = await renderAcmeAndOpenDialog();
    fireEvent.change(within(dialog).getByLabelText('Title'), {
      target: { value: 'Task for the displayed project' },
    });
    await submitAndFlush(dialog);
    expect(createRequests).toHaveLength(1);
    expect(createRequests[0]).toMatchObject({
      pjcode: 'acme',
      nameWithOwner: 'acme-org/acme-repo',
    });
  });

  it('keeps the previous target label and options, shows a failure naming the project, and still creates the task in the shown project when the chosen project stories list fails to load', async () => {
    failingListPjcodes.add('globex');
    const { dialog } = await renderAcmeAndOpenDialog();
    fireEvent.change(within(dialog).getByLabelText('Title'), {
      target: { value: 'Typed before the failed switch' },
    });
    fireEvent.change(within(dialog).getByLabelText('Body'), {
      target: { value: 'Body before the failed switch' },
    });
    chooseTargetProject(dialog, 'globex');

    await waitFor(() => {
      expect(within(dialog).getByText(/globex/i)).toBeInTheDocument();
    });
    expect(findButtonByText(dialog, 'acme ▾')).toBeDefined();
    expect(findButtonByText(dialog, 'globex ▾')).toBeUndefined();
    expect(within(dialog).getByText('Acme only story')).toBeInTheDocument();
    expect(within(dialog).getByText('acme-agent')).toBeInTheDocument();
    expect(within(dialog).queryByText('Globex only story')).toBeNull();
    expect(within(dialog).queryByText('globex-agent')).toBeNull();
    expect(within(dialog).getByLabelText('Title')).toHaveValue(
      'Typed before the failed switch',
    );
    expect(within(dialog).getByLabelText('Body')).toHaveValue(
      'Body before the failed switch',
    );

    await submitAndFlush(dialog);
    expect(createRequests).toHaveLength(1);
    expect(createRequests[0]).toMatchObject({
      pjcode: 'acme',
      nameWithOwner: 'acme-org/acme-repo',
      title: 'Typed before the failed switch',
    });
  });

  it('switches the label and options to the project when it is picked again after a failed load and the load now succeeds', async () => {
    failingListPjcodes.add('globex');
    const { dialog } = await renderAcmeAndOpenDialog();
    fireEvent.change(within(dialog).getByLabelText('Title'), {
      target: { value: 'Typed across the retry' },
    });
    chooseTargetProject(dialog, 'globex');
    await waitFor(() => {
      expect(within(dialog).getByText(/globex/i)).toBeInTheDocument();
    });
    expect(findButtonByText(dialog, 'acme ▾')).toBeDefined();

    failingListPjcodes.clear();
    chooseTargetProject(dialog, 'globex');
    await waitFor(() => {
      expect(within(dialog).getByText('Globex only story')).toBeInTheDocument();
    });
    expect(findButtonByText(dialog, 'globex ▾')).toBeDefined();
    expect(within(dialog).getByText('globex-agent')).toBeInTheDocument();
    expect(within(dialog).queryByText('Acme only story')).toBeNull();
    expect(within(dialog).getByLabelText('Title')).toHaveValue(
      'Typed across the retry',
    );
  });

  it('shows an error, keeps the dialog open with the draft and sends no create request when the chosen project has no repository', async () => {
    nullNameWithOwnerPjcodes.add('globex');
    const { view, dialog } = await renderAcmeAndOpenDialog();
    fireEvent.change(within(dialog).getByLabelText('Title'), {
      target: { value: 'Task for a project without repository' },
    });
    chooseTargetProject(dialog, 'globex');
    await waitFor(() => {
      expect(within(dialog).getByText('Globex only story')).toBeInTheDocument();
    });
    await submitAndFlush(dialog);

    expect(createRequests).toHaveLength(0);
    const stillOpen = view.getByRole('dialog', { name: 'Create new task' });
    expect(within(stillOpen).getByRole('alert').textContent ?? '').not.toBe('');
    expect(within(stillOpen).getByLabelText('Title')).toHaveValue(
      'Task for a project without repository',
    );
  });

  it('shows every project disabled and none choosable when /api/projects carries no nameWithOwnerByPjcode map', async () => {
    projectsPayload = { pjcodes: ['acme', 'globex'] };
    const { dialog } = await renderAcmeAndOpenDialog();
    fireEvent.click(findButtonByText(dialog, 'acme ▾') as HTMLElement);
    const options = Array.from(
      document.querySelectorAll<HTMLButtonElement>(
        '.console-tab-pjname-dropdown .console-tab-pjname-option',
      ),
    );
    expect(options).toHaveLength(2);
    for (const option of options) {
      expect(option).toBeDisabled();
    }
    const globexListRequestCount = (): number =>
      requestedUrls.filter((url) =>
        /\/projects\/globex\/stories\/list\.json/.test(url),
      ).length;
    const countBeforeClick = globexListRequestCount();
    fireEvent.click(options[1]);
    await act(async () => {
      await jest.advanceTimersByTimeAsync(0);
    });
    expect(findButtonByText(dialog, 'acme ▾')).toBeDefined();
    expect(globexListRequestCount()).toBe(countBeforeClick);
  });

  it('disables only the projects lacking an entry when the nameWithOwnerByPjcode map is present', async () => {
    projectsPayload = {
      pjcodes: ['acme', 'globex'],
      nameWithOwnerByPjcode: { acme: 'acme-org/acme-repo' },
    };
    const { dialog } = await renderAcmeAndOpenDialog();
    fireEvent.click(findButtonByText(dialog, 'acme ▾') as HTMLElement);
    const options = Array.from(
      document.querySelectorAll<HTMLButtonElement>(
        '.console-tab-pjname-dropdown .console-tab-pjname-option',
      ),
    );
    expect(options.map((o) => o.disabled)).toEqual([false, true]);
  });

  it('keeps the Title and Body edited after a failed create when the target is switched to another project and back', async () => {
    failCreates = true;
    const { view, dialog } = await renderAcmeAndOpenDialog();
    fireEvent.change(within(dialog).getByLabelText('Title'), {
      target: { value: 'Original failing title' },
    });
    fireEvent.change(within(dialog).getByLabelText('Body'), {
      target: { value: 'Original failing body' },
    });
    await submitAndFlush(dialog);
    const reopened = await waitFor(() =>
      view.getByRole('dialog', { name: 'Create new task' }),
    );
    expect(within(reopened).getByLabelText('Title')).toHaveValue(
      'Original failing title',
    );

    fireEvent.change(within(reopened).getByLabelText('Title'), {
      target: { value: 'Edited after failure' },
    });
    fireEvent.change(within(reopened).getByLabelText('Body'), {
      target: { value: 'Body edited after failure' },
    });
    const currentDialog = (): HTMLElement =>
      view.getByRole('dialog', { name: 'Create new task' });
    chooseTargetProject(currentDialog(), 'globex');
    await waitFor(() => {
      expect(
        within(currentDialog()).getByText('Globex only story'),
      ).toBeInTheDocument();
    });
    expect(within(currentDialog()).getByLabelText('Title')).toHaveValue(
      'Edited after failure',
    );
    chooseTargetProject(currentDialog(), 'acme');
    await waitFor(() => {
      expect(
        within(currentDialog()).getByText('Acme only story'),
      ).toBeInTheDocument();
    });
    expect(findButtonByText(currentDialog(), 'acme ▾')).toBeDefined();
    expect(within(currentDialog()).getByLabelText('Title')).toHaveValue(
      'Edited after failure',
    );
    expect(within(currentDialog()).getByLabelText('Body')).toHaveValue(
      'Body edited after failure',
    );
  });

  it('keeps the Title and Body seeded from a failed create when the target is switched to another project without editing, and when switched back', async () => {
    failCreates = true;
    const { view, dialog } = await renderAcmeAndOpenDialog();
    fireEvent.change(within(dialog).getByLabelText('Title'), {
      target: { value: 'Seeded failing title' },
    });
    fireEvent.change(within(dialog).getByLabelText('Body'), {
      target: { value: 'Seeded failing body' },
    });
    await submitAndFlush(dialog);
    const currentDialog = (): HTMLElement =>
      view.getByRole('dialog', { name: 'Create new task' });
    await waitFor(() => {
      expect(within(currentDialog()).getByLabelText('Title')).toHaveValue(
        'Seeded failing title',
      );
    });

    chooseTargetProject(currentDialog(), 'globex');
    await waitFor(() => {
      expect(
        within(currentDialog()).getByText('Globex only story'),
      ).toBeInTheDocument();
    });
    expect(within(currentDialog()).getByLabelText('Title')).toHaveValue(
      'Seeded failing title',
    );
    expect(within(currentDialog()).getByLabelText('Body')).toHaveValue(
      'Seeded failing body',
    );

    chooseTargetProject(currentDialog(), 'acme');
    await waitFor(() => {
      expect(
        within(currentDialog()).getByText('Acme only story'),
      ).toBeInTheDocument();
    });
    expect(within(currentDialog()).getByLabelText('Title')).toHaveValue(
      'Seeded failing title',
    );
    expect(within(currentDialog()).getByLabelText('Body')).toHaveValue(
      'Seeded failing body',
    );
  });

  it('shows the same-named Agent of the newly chosen project selected and submits its option id when the target is switched right after a failed create', async () => {
    agentNameOverrides.acme = 'developer';
    agentNameOverrides.globex = 'developer';
    failCreates = true;
    const { view, dialog } = await renderAcmeAndOpenDialog();
    fireEvent.change(within(dialog).getByLabelText('Title'), {
      target: { value: 'Agent kept by name' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'developer' }));
    await submitAndFlush(dialog);
    const currentDialog = (): HTMLElement =>
      view.getByRole('dialog', { name: 'Create new task' });
    await waitFor(() => {
      expect(within(currentDialog()).getByLabelText('Title')).toHaveValue(
        'Agent kept by name',
      );
    });
    expect(
      within(currentDialog()).getByRole('button', { name: 'developer' }),
    ).toHaveAttribute('aria-pressed', 'true');

    chooseTargetProject(currentDialog(), 'globex');
    await waitFor(() => {
      expect(
        within(currentDialog()).getByText('Globex only story'),
      ).toBeInTheDocument();
    });
    expect(
      within(currentDialog()).getByRole('button', { name: 'developer' }),
    ).toHaveAttribute('aria-pressed', 'true');

    failCreates = false;
    createRequests.length = 0;
    await submitAndFlush(currentDialog());
    expect(createRequests).toHaveLength(1);
    expect(createRequests[0]).toMatchObject({
      pjcode: 'globex',
      nameWithOwner: 'globex-org/globex-repo',
      agentOptionId: 'ag-globex',
    });
  });

  it('selects no Agent and submits no agent option id when the newly chosen project has no Agent of the selected name after a failed create', async () => {
    agentNameOverrides.acme = 'developer';
    failCreates = true;
    const { view, dialog } = await renderAcmeAndOpenDialog();
    fireEvent.change(within(dialog).getByLabelText('Title'), {
      target: { value: 'Agent cleared by name' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'developer' }));
    await submitAndFlush(dialog);
    const currentDialog = (): HTMLElement =>
      view.getByRole('dialog', { name: 'Create new task' });
    await waitFor(() => {
      expect(within(currentDialog()).getByLabelText('Title')).toHaveValue(
        'Agent cleared by name',
      );
    });

    chooseTargetProject(currentDialog(), 'globex');
    await waitFor(() => {
      expect(
        within(currentDialog()).getByText('Globex only story'),
      ).toBeInTheDocument();
    });
    expect(
      within(currentDialog()).getByRole('button', { name: 'globex-agent' }),
    ).toHaveAttribute('aria-pressed', 'false');

    failCreates = false;
    createRequests.length = 0;
    await submitAndFlush(currentDialog());
    expect(createRequests).toHaveLength(1);
    expect(createRequests[0]).toMatchObject({ pjcode: 'globex' });
    expect(createRequests[0].agentOptionId ?? null).toBeNull();
  });
});
