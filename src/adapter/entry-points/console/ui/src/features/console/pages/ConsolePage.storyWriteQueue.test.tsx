import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { ConsolePage } from './ConsolePage';

type Story = {
  id: string;
  name: string;
  color: string;
  description: string;
};

type StoryWriteOperation =
  'add' | 'rename' | 'delete' | 'description' | 'color';

const storiesPayload = (stories: readonly Story[]) => ({
  pjcode: 'acme',
  defaultNameWithOwner: 'o/r',
  generatedAt: '2026-06-19T00:00:00.000Z',
  statusOptions: [{ id: 'status', name: 'Awaiting Workspace', color: 'BLUE' }],
  agentOptions: [],
  storyOptions: stories.map(({ id, name, color }) => ({ id, name, color })),
  storyColors: Object.fromEntries(
    stories.map(({ name, color }) => [name, { color }]),
  ),
  stories: stories.map(({ id, name, color, description }) => ({
    storyName: name,
    storyOptionId: id,
    color,
    description,
    openItemCount: 0,
    storyViewUrl: null,
  })),
  items: [],
});

const initialStories: Story[] = [
  { id: 'st-a', name: 'Alpha story', color: 'BLUE', description: '' },
  { id: 'st-b', name: 'Beta story', color: 'RED', description: '' },
];

const rowNames = (): string[] =>
  Array.from(
    document.querySelectorAll(
      '.console-story-list-row .console-story-name-toggle',
    ),
  ).map((element) => element.textContent?.trim() ?? '');

const storyDotStyle = (name: string): string | null =>
  Array.from(document.querySelectorAll('.console-story-list-row'))
    .find((row) =>
      row
        .querySelector('.console-story-name-toggle')
        ?.textContent?.includes(name),
    )
    ?.querySelector('.console-story-dot')
    ?.getAttribute('style') ?? null;

const alphaStoryRow = (): HTMLElement => {
  const row = Array.from(
    document.querySelectorAll('.console-story-list-row'),
  ).find((candidate) =>
    candidate
      .querySelector('.console-story-name-toggle')
      ?.textContent?.includes('Alpha story'),
  );
  if (row === undefined) {
    throw new Error('Alpha story row not found');
  }
  return row as HTMLElement;
};

const storyRow = (name: string): HTMLElement => {
  const row = Array.from(
    document.querySelectorAll('.console-story-list-row'),
  ).find((candidate) =>
    candidate
      .querySelector('.console-story-name-toggle')
      ?.textContent?.includes(name),
  );
  if (row === undefined) {
    throw new Error(`${name} row not found`);
  }
  return row as HTMLElement;
};

const alphaOrRenamedStoryRow = (): HTMLElement => {
  const row = Array.from(
    document.querySelectorAll('.console-story-list-row'),
  ).find((candidate) => {
    const storyName = candidate.querySelector(
      '.console-story-name-toggle',
    )?.textContent;
    return (
      storyName?.includes('Alpha story') || storyName?.includes('Renamed story')
    );
  });
  if (row === undefined) {
    throw new Error('Expected the renamed or original story row');
  }
  return row as HTMLElement;
};

const setupFetch = (operationPath: string, completedStories: Story[]) => {
  const pendingReorder: Array<(ok: boolean) => void> = [];
  const pendingStatus: Array<(ok: boolean) => void> = [];
  const fetchMock = jest.fn(
    async (url: string, init?: RequestInit): Promise<Response> => {
      const listMatch = url.match(/\/projects\/[^/]+\/([^/]+)\/list\.json/);
      if (listMatch !== null) {
        return {
          ok: true,
          status: 200,
          json: async () => storiesPayload(initialStories),
        } as Response;
      }
      if (url === '/api/projects') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            pjcodes: ['acme'],
            defaultNameWithOwner: 'o/r',
          }),
        } as Response;
      }
      if (url === '/api/reorderstory' && init?.method === 'POST') {
        return new Promise<Response>((resolve) => {
          pendingReorder.push((ok) =>
            resolve({
              ok,
              status: ok ? 200 : 400,
              json: async () => (ok ? {} : { error: 'reorder failed' }),
              text: async () =>
                ok ? '{}' : JSON.stringify({ error: 'reorder failed' }),
            } as Response),
          );
        });
      }
      if (url === operationPath && init?.method === 'POST') {
        return {
          ok: true,
          status: 200,
          json: async () => ({ ok: true, storyWriteId: 'write-1' }),
          text: async () =>
            JSON.stringify({ ok: true, storyWriteId: 'write-1' }),
        } as Response;
      }
      if (url === '/api/storywritestatus' && init?.method === 'POST') {
        return new Promise<Response>((resolve) => {
          pendingStatus.push((ok) =>
            resolve({
              ok,
              status: ok ? 200 : 400,
              json: async () =>
                ok
                  ? { ok: true, stories: completedStories }
                  : { error: 'story write failed' },
              text: async () =>
                ok
                  ? JSON.stringify({ ok: true, stories: completedStories })
                  : JSON.stringify({ error: 'story write failed' }),
            } as Response),
          );
        });
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({ body: '# body' }),
      } as Response;
    },
  );
  global.fetch = fetchMock as unknown as typeof fetch;
  return { fetchMock, pendingReorder, pendingStatus };
};

const openOverflow = (): void => {
  fireEvent.click(
    within(alphaStoryRow()).getByRole('button', { name: 'More options' }),
  );
};

const submitStoryWrite = (operation: StoryWriteOperation): void => {
  if (operation === 'add') {
    fireEvent.click(screen.getByRole('button', { name: 'Add story' }));
    fireEvent.change(screen.getByPlaceholderText('Story name'), {
      target: { value: 'Gamma story' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    return;
  }
  if (operation === 'color') {
    fireEvent.click(
      within(alphaStoryRow()).getByRole('button', { name: 'More options' }),
    );
  } else {
    openOverflow();
  }
  if (operation === 'rename') {
    fireEvent.click(screen.getByRole('menuitem', { name: 'Rename' }));
    fireEvent.change(screen.getByPlaceholderText('Story name'), {
      target: { value: 'Renamed story' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Rename' }));
    return;
  }
  if (operation === 'delete') {
    fireEvent.click(screen.getByRole('menuitem', { name: 'Delete story' }));
    fireEvent.click(screen.getByRole('button', { name: 'Keep child tasks' }));
    return;
  }
  if (operation === 'color') {
    fireEvent.click(screen.getByRole('menuitem', { name: 'Change color' }));
    fireEvent.click(screen.getAllByRole('button', { name: 'GREEN' })[0]);
    return;
  }
  fireEvent.click(screen.getByRole('menuitem', { name: 'Edit description' }));
  fireEvent.change(screen.getByPlaceholderText('Story description'), {
    target: { value: 'Updated description' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
};

const setupOrderingFetch = (
  operationPath: string,
  statusStories: readonly Story[],
  reorderStories: readonly Story[],
) => {
  const pendingReorder: Array<(ok: boolean) => void> = [];
  const pendingStatus: Array<(ok: boolean) => void> = [];
  const fetchMock = jest.fn(
    async (url: string, init?: RequestInit): Promise<Response> => {
      const listMatch = url.match(/\/projects\/[^/]+\/([^/]+)\/list\.json/);
      if (listMatch !== null) {
        return {
          ok: true,
          status: 200,
          json: async () => storiesPayload(initialStories),
        } as Response;
      }
      if (url === '/api/projects') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            pjcodes: ['acme'],
            defaultNameWithOwner: 'o/r',
          }),
        } as Response;
      }
      if (url === '/api/reorderstory' && init?.method === 'POST') {
        return new Promise<Response>((resolve) => {
          pendingReorder.push((ok) =>
            resolve({
              ok,
              status: ok ? 200 : 400,
              json: async () =>
                ok
                  ? storiesPayload(reorderStories)
                  : { error: 'reorder failed' },
              text: async () =>
                ok
                  ? JSON.stringify(storiesPayload(reorderStories))
                  : JSON.stringify({ error: 'reorder failed' }),
            } as Response),
          );
        });
      }
      if (url === operationPath && init?.method === 'POST') {
        return {
          ok: true,
          status: 200,
          json: async () => ({ ok: true, storyWriteId: 'write-1' }),
          text: async () =>
            JSON.stringify({ ok: true, storyWriteId: 'write-1' }),
        } as Response;
      }
      if (url === '/api/storywritestatus' && init?.method === 'POST') {
        return new Promise<Response>((resolve) => {
          pendingStatus.push((ok) =>
            resolve({
              ok,
              status: ok ? 200 : 400,
              json: async () =>
                ok
                  ? { ok: true, stories: statusStories }
                  : { error: 'story write failed' },
              text: async () =>
                ok
                  ? JSON.stringify({ ok: true, stories: statusStories })
                  : JSON.stringify({ error: 'story write failed' }),
            } as Response),
          );
        });
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({ body: '# body' }),
      } as Response;
    },
  );
  global.fetch = fetchMock as unknown as typeof fetch;
  return { fetchMock, pendingReorder, pendingStatus };
};

describe('ConsolePage early-answered story writes', () => {
  afterEach(() => jest.restoreAllMocks());

  it.each([
    [
      'add',
      '/api/addstory',
      [
        { id: 'st-a', name: 'Alpha story', color: 'BLUE', description: '' },
        { id: 'st-b', name: 'Beta story', color: 'RED', description: '' },
        { id: 'st-c', name: 'Gamma story', color: 'GREEN', description: '' },
      ],
    ],
    [
      'rename',
      '/api/renamestory',
      [
        { id: 'st-a', name: 'Renamed story', color: 'BLUE', description: '' },
        { id: 'st-b', name: 'Beta story', color: 'RED', description: '' },
      ],
    ],
    [
      'delete',
      '/api/deletestory',
      [{ id: 'st-b', name: 'Beta story', color: 'RED', description: '' }],
    ],
    [
      'description',
      '/api/storydescription',
      [
        {
          id: 'st-a',
          name: 'Alpha story',
          color: 'BLUE',
          description: 'Updated description',
        },
        { id: 'st-b', name: 'Beta story', color: 'RED', description: '' },
      ],
    ],
  ])(
    'closes the %s dialog, polls its status, and keeps the later change after reorder',
    async (operation, path, completed) => {
      const { fetchMock, pendingReorder, pendingStatus } = setupFetch(
        path,
        completed,
      );
      window.history.replaceState({}, '', '/projects/acme/stories?k=token');
      render(<ConsolePage />);
      await waitFor(() =>
        expect(rowNames()).toEqual(['Alpha story', 'Beta story']),
      );

      fireEvent.click(
        within(alphaStoryRow()).getByRole('button', { name: 'Move down' }),
      );
      submitStoryWrite(operation as StoryWriteOperation);
      await waitFor(() =>
        expect(fetchMock.mock.calls.some(([url]) => url === path)).toBe(true),
      );
      await waitFor(() => expect(pendingStatus).toHaveLength(1));
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(screen.getByRole('button', { name: 'Add story' })).toBeEnabled();
      expect(
        within(
          screen
            .getByText('Beta story')
            .closest('.console-story-list-row') as HTMLElement,
        ).getByRole('button', { name: 'More options' }),
      ).toBeEnabled();

      act(() => pendingReorder[0](true));
      act(() => pendingStatus[0](true));
      await waitFor(() =>
        expect(rowNames()).toEqual(completed.map((story) => story.name)),
      );
    },
  );

  it('shows a failed deferred color change and restores its original color', async () => {
    const { fetchMock, pendingReorder, pendingStatus } = setupOrderingFetch(
      '/api/storycolor',
      [
        { id: 'st-a', name: 'Alpha story', color: 'GREEN', description: '' },
        { id: 'st-b', name: 'Beta story', color: 'RED', description: '' },
      ],
      initialStories,
    );
    window.history.replaceState({}, '', '/projects/acme/stories?k=token');
    render(<ConsolePage />);
    await waitFor(() =>
      expect(rowNames()).toEqual(['Alpha story', 'Beta story']),
    );
    fireEvent.click(
      within(alphaOrRenamedStoryRow()).getByRole('button', {
        name: 'Move down',
      }),
    );
    submitStoryWrite('color');
    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(([url]) => url === '/api/storycolor'),
      ).toBe(true),
    );
    await waitFor(() => expect(pendingStatus).toHaveLength(1));
    act(() => pendingStatus[0](false));
    act(() => pendingReorder[0](true));
    await waitFor(() =>
      expect(screen.getByText('story write failed')).toBeInTheDocument(),
    );
    expect(
      within(alphaStoryRow()).getByRole('button', { name: 'More options' }),
    ).toBeInTheDocument();
  });

  it.each([true, false])(
    'keeps a rename after a failed reorder regardless of completion order (%s)',
    async (statusFirst) => {
      const completed = [
        { id: 'st-a', name: 'Renamed story', color: 'BLUE', description: '' },
        { id: 'st-b', name: 'Beta story', color: 'RED', description: '' },
      ];
      const { fetchMock, pendingReorder, pendingStatus } = setupOrderingFetch(
        '/api/renamestory',
        completed,
        [
          { id: 'st-b', name: 'Beta story', color: 'RED', description: '' },
          { id: 'st-a', name: 'Alpha story', color: 'BLUE', description: '' },
        ],
      );
      window.history.replaceState({}, '', '/projects/acme/stories?k=token');
      render(<ConsolePage />);
      await waitFor(() =>
        expect(rowNames()).toEqual(['Alpha story', 'Beta story']),
      );

      fireEvent.click(
        within(alphaStoryRow()).getByRole('button', { name: 'Move down' }),
      );
      submitStoryWrite('rename');
      await waitFor(() =>
        expect(
          fetchMock.mock.calls.some(([url]) => url === '/api/renamestory'),
        ).toBe(true),
      );
      await waitFor(() => expect(pendingStatus).toHaveLength(1));

      if (statusFirst) {
        act(() => pendingStatus[0](true));
        act(() => pendingReorder[0](false));
      } else {
        act(() => pendingReorder[0](false));
        act(() => pendingStatus[0](true));
      }

      await waitFor(() =>
        expect(rowNames()).toEqual(['Renamed story', 'Beta story']),
      );
    },
  );

  it('hides a deleted story before the reorder or delete status answers', async () => {
    const { fetchMock, pendingStatus } = setupFetch(
      '/api/deletestory',
      initialStories,
    );
    window.history.replaceState({}, '', '/projects/acme/stories?k=token');
    render(<ConsolePage />);
    await waitFor(() =>
      expect(rowNames()).toEqual(['Alpha story', 'Beta story']),
    );

    fireEvent.click(
      within(alphaStoryRow()).getByRole('button', { name: 'Move down' }),
    );
    submitStoryWrite('delete');
    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(([url]) => url === '/api/deletestory'),
      ).toBe(true),
    );
    await waitFor(() => expect(pendingStatus).toHaveLength(1));

    expect(rowNames()).toEqual(['Beta story']);
  });

  it('clears an add error after a later add succeeds', async () => {
    const { fetchMock, pendingStatus } = setupFetch(
      '/api/addstory',
      initialStories,
    );
    window.history.replaceState({}, '', '/projects/acme/stories?k=token');
    render(<ConsolePage />);
    await waitFor(() =>
      expect(rowNames()).toEqual(['Alpha story', 'Beta story']),
    );

    submitStoryWrite('add');
    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(([url]) => url === '/api/addstory'),
      ).toBe(true),
    );
    await waitFor(() => expect(pendingStatus).toHaveLength(1));
    act(() => pendingStatus[0](false));
    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent('story write failed'),
    );

    submitStoryWrite('add');
    await waitFor(() => expect(pendingStatus).toHaveLength(2));
    act(() => pendingStatus[1](true));
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  });

  it('clears a rename error after a later rename succeeds', async () => {
    const completed = [
      { id: 'st-a', name: 'Renamed again', color: 'BLUE', description: '' },
      { id: 'st-b', name: 'Beta story', color: 'RED', description: '' },
    ];
    const { fetchMock, pendingStatus } = setupFetch(
      '/api/renamestory',
      completed,
    );
    window.history.replaceState({}, '', '/projects/acme/stories?k=token');
    render(<ConsolePage />);
    await waitFor(() =>
      expect(rowNames()).toEqual(['Alpha story', 'Beta story']),
    );

    submitStoryWrite('rename');
    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(([url]) => url === '/api/renamestory'),
      ).toBe(true),
    );
    await waitFor(() => expect(pendingStatus).toHaveLength(1));
    act(() => pendingStatus[0](false));
    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent('story write failed'),
    );

    fireEvent.click(
      within(storyRow('Renamed story')).getByRole('button', {
        name: 'More options',
      }),
    );
    fireEvent.click(screen.getByRole('menuitem', { name: 'Rename' }));
    fireEvent.change(screen.getByPlaceholderText('Story name'), {
      target: { value: 'Renamed again' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Rename' }));
    await waitFor(() => expect(pendingStatus).toHaveLength(2));
    act(() => pendingStatus[1](true));
    await waitFor(() =>
      expect(rowNames()).toEqual(['Renamed again', 'Beta story']),
    );
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('does not render an added story before its unanswered status', async () => {
    const { fetchMock, pendingReorder, pendingStatus } = setupFetch(
      '/api/addstory',
      [
        ...initialStories,
        { id: 'st-c', name: 'Gamma story', color: 'GREEN', description: '' },
      ],
    );
    window.history.replaceState({}, '', '/projects/acme/stories?k=token');
    render(<ConsolePage />);
    await waitFor(() =>
      expect(rowNames()).toEqual(['Alpha story', 'Beta story']),
    );

    fireEvent.click(
      within(alphaStoryRow()).getByRole('button', { name: 'Move down' }),
    );
    submitStoryWrite('add');
    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(([url]) => url === '/api/addstory'),
      ).toBe(true),
    );
    await waitFor(() => expect(pendingStatus).toHaveLength(1));
    expect(rowNames()).toEqual(['Beta story', 'Alpha story']);
    expect(screen.queryByText('Gamma story')).toBeNull();
    expect(pendingReorder).toHaveLength(1);
  });

  it('recovers from a failed rename reload before later reorder failures', async () => {
    const serverStories = [
      { id: 'st-b', name: 'Beta story', color: 'RED', description: '' },
      { id: 'st-a', name: 'Alpha story', color: 'BLUE', description: '' },
      { id: 'st-c', name: 'Gamma story', color: 'GREEN', description: '' },
    ];
    const pendingReorder: Array<(ok: boolean) => void> = [];
    let listRequests = 0;
    let reorderRequests = 0;
    let renameSubmitted = false;
    let renameStatusFailed = false;
    let postRenameListRequests = 0;
    const fetchMock = jest.fn(
      async (url: string, init?: RequestInit): Promise<Response> => {
        if (url.match(/\/projects\/[^/]+\/[^/]+\/list\.json/) !== null) {
          listRequests += 1;
          if (renameStatusFailed) {
            postRenameListRequests += 1;
          }
          if (postRenameListRequests === 1) {
            return Promise.reject(new Error('list reload failed'));
          }
          return {
            ok: true,
            status: 200,
            json: async () =>
              storiesPayload(
                !renameSubmitted
                  ? [
                      ...initialStories,
                      {
                        id: 'st-c',
                        name: 'Gamma story',
                        color: 'GREEN',
                        description: '',
                      },
                    ]
                  : serverStories,
              ),
          } as Response;
        }
        if (url === '/api/projects') {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              pjcodes: ['acme'],
              defaultNameWithOwner: 'o/r',
            }),
          } as Response;
        }
        if (url === '/api/renamestory' && init?.method === 'POST') {
          renameSubmitted = true;
          return {
            ok: true,
            status: 200,
            json: async () => ({ ok: true, storyWriteId: 'rename-write' }),
            text: async () =>
              JSON.stringify({ ok: true, storyWriteId: 'rename-write' }),
          } as Response;
        }
        if (url === '/api/storywritestatus' && init?.method === 'POST') {
          renameStatusFailed = true;
          return {
            ok: false,
            status: 400,
            json: async () => ({ error: 'rename failed' }),
            text: async () => JSON.stringify({ error: 'rename failed' }),
          } as Response;
        }
        if (url === '/api/reorderstory' && init?.method === 'POST') {
          reorderRequests += 1;
          return new Promise<Response>((resolve) => {
            pendingReorder.push((ok) =>
              resolve({
                ok,
                status: ok ? 200 : 400,
                json: async () =>
                  ok
                    ? storiesPayload(serverStories)
                    : { error: 'reorder failed' },
                text: async () =>
                  ok
                    ? JSON.stringify(storiesPayload(serverStories))
                    : JSON.stringify({ error: 'reorder failed' }),
              } as Response),
            );
          });
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({ body: '# body' }),
        } as Response;
      },
    );
    global.fetch = fetchMock as unknown as typeof fetch;
    window.history.replaceState({}, '', '/projects/acme/stories?k=token');
    render(<ConsolePage />);
    await waitFor(() =>
      expect(rowNames()).toEqual(['Alpha story', 'Beta story', 'Gamma story']),
    );

    submitStoryWrite('rename');
    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent('rename failed'),
    );

    fireEvent.click(
      within(alphaOrRenamedStoryRow()).getByRole('button', {
        name: 'Move down',
      }),
    );
    await waitFor(() => expect(reorderRequests).toBe(1));
    act(() => pendingReorder[0](true));
    await waitFor(() =>
      expect(rowNames()).toEqual(serverStories.map((story) => story.name)),
    );

    fireEvent.click(
      within(alphaOrRenamedStoryRow()).getByRole('button', {
        name: 'Move down',
      }),
    );
    await waitFor(() => expect(reorderRequests).toBe(2));
    act(() => pendingReorder[1](false));
    await waitFor(() =>
      expect(rowNames()).toEqual(serverStories.map((story) => story.name)),
    );
    expect(screen.getByText('reorder failed')).toBeInTheDocument();
  });

  it.each([true, false])(
    'shows an early-answered added story in the reordered order (%s)',
    async (statusFirst) => {
      const reorderedStories = [
        { id: 'st-b', name: 'Beta story', color: 'RED', description: '' },
        { id: 'st-a', name: 'Alpha story', color: 'BLUE', description: '' },
        { id: 'st-c', name: 'Gamma story', color: 'GREEN', description: '' },
      ];
      const { fetchMock, pendingReorder, pendingStatus } = setupOrderingFetch(
        '/api/addstory',
        reorderedStories,
        [
          { id: 'st-b', name: 'Beta story', color: 'RED', description: '' },
          { id: 'st-a', name: 'Alpha story', color: 'BLUE', description: '' },
        ],
      );
      window.history.replaceState({}, '', '/projects/acme/stories?k=token');
      render(<ConsolePage />);
      await waitFor(() =>
        expect(rowNames()).toEqual(['Alpha story', 'Beta story']),
      );

      fireEvent.click(
        within(alphaStoryRow()).getByRole('button', { name: 'Move down' }),
      );
      submitStoryWrite('add');
      await waitFor(() =>
        expect(
          fetchMock.mock.calls.some(([url]) => url === '/api/addstory'),
        ).toBe(true),
      );
      await waitFor(() => expect(pendingStatus).toHaveLength(1));

      if (statusFirst) {
        act(() => pendingStatus[0](true));
        act(() => pendingReorder[0](true));
      } else {
        act(() => pendingReorder[0](true));
        act(() => pendingStatus[0](true));
      }

      await waitFor(() =>
        expect(rowNames()).toEqual(reorderedStories.map((story) => story.name)),
      );
    },
  );

  it.each([
    [
      'add',
      '/api/addstory',
      [
        { id: 'st-b', name: 'Beta story', color: 'RED', description: '' },
        { id: 'st-a', name: 'Alpha story', color: 'BLUE', description: '' },
        { id: 'st-c', name: 'Gamma story', color: 'GREEN', description: '' },
      ],
      'story write status first',
    ],
    [
      'add',
      '/api/addstory',
      [
        { id: 'st-b', name: 'Beta story', color: 'RED', description: '' },
        { id: 'st-a', name: 'Alpha story', color: 'BLUE', description: '' },
        { id: 'st-c', name: 'Gamma story', color: 'GREEN', description: '' },
      ],
      'reorder first',
    ],
    [
      'rename',
      '/api/renamestory',
      [
        { id: 'st-b', name: 'Beta story', color: 'RED', description: '' },
        { id: 'st-a', name: 'Renamed story', color: 'BLUE', description: '' },
      ],
      'story write status first',
    ],
    [
      'rename',
      '/api/renamestory',
      [
        { id: 'st-b', name: 'Beta story', color: 'RED', description: '' },
        { id: 'st-a', name: 'Renamed story', color: 'BLUE', description: '' },
      ],
      'reorder first',
    ],
    [
      'delete',
      '/api/deletestory',
      [{ id: 'st-b', name: 'Beta story', color: 'RED', description: '' }],
      'story write status first',
    ],
    [
      'delete',
      '/api/deletestory',
      [{ id: 'st-b', name: 'Beta story', color: 'RED', description: '' }],
      'reorder first',
    ],
    [
      'description',
      '/api/storydescription',
      [
        { id: 'st-b', name: 'Beta story', color: 'RED', description: '' },
        {
          id: 'st-a',
          name: 'Alpha story',
          color: 'BLUE',
          description: 'Updated description',
        },
      ],
      'story write status first',
    ],
    [
      'description',
      '/api/storydescription',
      [
        { id: 'st-b', name: 'Beta story', color: 'RED', description: '' },
        {
          id: 'st-a',
          name: 'Alpha story',
          color: 'BLUE',
          description: 'Updated description',
        },
      ],
      'reorder first',
    ],
    [
      'color',
      '/api/storycolor',
      [
        { id: 'st-b', name: 'Beta story', color: 'RED', description: '' },
        { id: 'st-a', name: 'Alpha story', color: 'GREEN', description: '' },
      ],
      'story write status first',
    ],
    [
      'color',
      '/api/storycolor',
      [
        { id: 'st-b', name: 'Beta story', color: 'RED', description: '' },
        { id: 'st-a', name: 'Alpha story', color: 'GREEN', description: '' },
      ],
      'reorder first',
    ],
  ] as const)(
    'keeps the later %s change when %s',
    async (operation, path, laterStories, statusFirst) => {
      const reorderStories = [
        { id: 'st-b', name: 'Beta story', color: 'RED', description: '' },
        { id: 'st-a', name: 'Alpha story', color: 'BLUE', description: '' },
      ];
      const { fetchMock, pendingReorder, pendingStatus } = setupOrderingFetch(
        path,
        laterStories,
        reorderStories,
      );
      window.history.replaceState({}, '', '/projects/acme/stories?k=token');
      render(<ConsolePage />);
      await waitFor(() =>
        expect(rowNames()).toEqual(['Alpha story', 'Beta story']),
      );

      const initialColor = storyDotStyle('Alpha story');
      fireEvent.click(
        within(alphaStoryRow()).getByRole('button', { name: 'Move down' }),
      );
      submitStoryWrite(operation);
      await waitFor(() =>
        expect(fetchMock.mock.calls.some(([url]) => url === path)).toBe(true),
      );
      await waitFor(() => expect(pendingStatus).toHaveLength(1));

      if (statusFirst === 'story write status first') {
        act(() => pendingStatus[0](true));
        await waitFor(() =>
          expect(rowNames()).toEqual(laterStories.map((story) => story.name)),
        );
        act(() => pendingReorder[0](true));
      } else {
        act(() => pendingReorder[0](true));
        await waitFor(() =>
          expect(rowNames()).toEqual(
            (operation === 'add' ? reorderStories : laterStories).map(
              (story) => story.name,
            ),
          ),
        );
        act(() => pendingStatus[0](true));
      }

      await waitFor(() =>
        expect(rowNames()).toEqual(laterStories.map((story) => story.name)),
      );
      if (operation === 'color') {
        expect(storyDotStyle('Alpha story')).not.toBe(initialColor);
      }
      if (operation === 'description') {
        expect(screen.getByText('Updated description')).toBeInTheDocument();
      }
    },
  );
});
