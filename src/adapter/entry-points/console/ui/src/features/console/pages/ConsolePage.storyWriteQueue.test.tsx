import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ConsolePage } from './ConsolePage';

type Story = {
  id: string;
  name: string;
  color: string;
  description: string;
};

const storiesPayload = (stories: Story[]) => ({
  pjcode: 'acme',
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
    document.querySelectorAll('.console-story-list-row .console-story-name-toggle'),
  ).map((element) => element.textContent?.trim() ?? '');

const setupFetch = (operationPath: string, completedStories: Story[]) => {
  const pendingReorder: Array<(ok: boolean) => void> = [];
  const pendingStatus: Array<(ok: boolean) => void> = [];
  const fetchMock = jest.fn(async (url: string, init?: RequestInit): Promise<Response> => {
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
        json: async () => ({ pjcodes: ['acme'] }),
      } as Response;
    }
    if (url === '/api/reorderstory' && init?.method === 'POST') {
      return new Promise<Response>((resolve) => {
        pendingReorder.push((ok) =>
          resolve({
            ok,
            status: ok ? 200 : 400,
            json: async () => (ok ? {} : { error: 'reorder failed' }),
            text: async () => (ok ? '{}' : JSON.stringify({ error: 'reorder failed' })),
          } as Response),
        );
      });
    }
    if (url === operationPath && init?.method === 'POST') {
      return {
        ok: true,
        status: 200,
        json: async () => ({ ok: true, storyWriteId: 'write-1' }),
        text: async () => JSON.stringify({ ok: true, storyWriteId: 'write-1' }),
      } as Response;
    }
    if (url === '/api/storywritestatus' && init?.method === 'POST') {
      return new Promise<Response>((resolve) => {
        pendingStatus.push((ok) =>
          resolve({
            ok,
            status: ok ? 200 : 400,
            json: async () =>
              ok ? { ok: true, stories: completedStories } : { error: 'story write failed' },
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
  });
  global.fetch = fetchMock as unknown as typeof fetch;
  return { fetchMock, pendingReorder, pendingStatus };
};

const openOverflow = (): void => {
  fireEvent.click(screen.getAllByRole('button', { name: 'More options' })[0]);
};

const submitStoryWrite = (operation: string): void => {
  if (operation === 'add') {
    fireEvent.click(screen.getByRole('button', { name: 'Add story' }));
    fireEvent.change(screen.getByPlaceholderText('Story name'), {
      target: { value: 'Gamma story' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    return;
  }
  openOverflow();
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
  fireEvent.click(screen.getByRole('menuitem', { name: 'Edit description' }));
  fireEvent.change(screen.getByPlaceholderText('Story description'), {
    target: { value: 'Updated description' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
};

describe('ConsolePage early-answered story writes', () => {
  afterEach(() => jest.restoreAllMocks());

  it.each([
    ['add', '/api/addstory', [{ id: 'st-a', name: 'Alpha story', color: 'BLUE', description: '' }, { id: 'st-b', name: 'Beta story', color: 'RED', description: '' }, { id: 'st-c', name: 'Gamma story', color: 'GREEN', description: '' }]],
    ['rename', '/api/renamestory', [{ id: 'st-a', name: 'Renamed story', color: 'BLUE', description: '' }, { id: 'st-b', name: 'Beta story', color: 'RED', description: '' }]],
    ['delete', '/api/deletestory', [{ id: 'st-b', name: 'Beta story', color: 'RED', description: '' }]],
    ['description', '/api/storydescription', [{ id: 'st-a', name: 'Alpha story', color: 'BLUE', description: 'Updated description' }, { id: 'st-b', name: 'Beta story', color: 'RED', description: '' }]],
  ])('closes the %s dialog, polls its status, and keeps the later change after reorder', async (operation, path, completed) => {
    const { fetchMock, pendingReorder, pendingStatus } = setupFetch(path, completed);
    window.history.replaceState({}, '', '/projects/acme/stories?k=token');
    render(<ConsolePage />);
    await waitFor(() => expect(rowNames()).toEqual(['Alpha story', 'Beta story']));

    fireEvent.click(screen.getAllByRole('button', { name: 'Move down' })[0]);
    submitStoryWrite(operation);
    await waitFor(() => expect(fetchMock.mock.calls.some(([url]) => url === path)).toBe(true));
    await waitFor(() => expect(pendingStatus).toHaveLength(1));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByRole('button', { name: 'Add story' })).toBeEnabled();
    expect(screen.getAllByRole('button', { name: 'Move down' })[0]).toBeEnabled();

    act(() => pendingReorder[0](true));
    act(() => pendingStatus[0](true));
    await waitFor(() => expect(rowNames()).toEqual(completed.map((story) => story.name)));
  });

  it('shows a failed deferred color change and restores its original color', async () => {
    const { fetchMock, pendingStatus } = setupFetch('/api/storycolor', initialStories);
    window.history.replaceState({}, '', '/projects/acme/stories?k=token');
    render(<ConsolePage />);
    await waitFor(() => expect(rowNames()).toEqual(['Alpha story', 'Beta story']));
    openOverflow();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Change color' }));
    fireEvent.click(screen.getByRole('button', { name: 'GREEN' }));
    await waitFor(() => expect(fetchMock.mock.calls.some(([url]) => url === '/api/storycolor')).toBe(true));
    await waitFor(() => expect(pendingStatus).toHaveLength(1));
    act(() => pendingStatus[0](false));
    await waitFor(() => expect(screen.getByText('story write failed')).toBeInTheDocument());
    expect(screen.getByRole('button', { name: 'More options' })).toBeInTheDocument();
  });
});
