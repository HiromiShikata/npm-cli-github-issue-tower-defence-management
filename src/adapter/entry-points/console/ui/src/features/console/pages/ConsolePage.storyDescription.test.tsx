import { fireEvent, render, waitFor } from '@testing-library/react';
import * as consoleApi from '../lib/consoleApi';
import { ConsolePage } from './ConsolePage';

const response = (body: unknown): Response =>
  ({
    ok: true,
    status: 200,
    json: async () => body,
  }) as Response;

describe('ConsolePage story description writes', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('keeps the newly saved description when the write response omits descriptions', async () => {
    const story = {
      storyName: 'Story',
      storyOptionId: 'st1',
      color: 'BLUE',
      description: 'old description',
      openItemCount: 1,
      storyViewUrl: null,
      items: [
        {
          number: 1,
          title: 'Task',
          status: 'Open',
          isPr: false,
          projectItemId: 'item-1',
          itemId: 'item-1',
          story: 'Story',
        },
      ],
    };
    jest
      .spyOn(consoleApi, 'postConsoleUpdateStoryDescription')
      .mockResolvedValue([{ id: 'st1', name: 'Story', color: 'BLUE' }]);
    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
      const url =
        typeof input === 'string'
          ? input
          : input instanceof URL
            ? input.href
            : input.url;
      if (url === '/api/projects') {
        return response({ pjcodes: ['acme'] });
      }
      if (url === '/projects/acme/lists') {
        return response({
          revision: 1,
          tabs: {
            stories: {
              pjcode: 'acme',
              generatedAt: '2026-06-19T00:00:00.000Z',
              statusOptions: [],
              agentOptions: [],
              storyOptions: [{ id: 'st1', name: 'Story', color: 'BLUE' }],
              storyColors: { Story: { color: 'BLUE' } },
              stories: [story],
              items: [],
              defaultNameWithOwner: null,
              storyOrder: ['st1'],
              timerEndsAt: null,
              timerTotalSeconds: null,
            },
          },
        });
      }
      return response({});
    }) as unknown as typeof fetch;
    window.history.replaceState({}, '', '/projects/acme/stories');

    const view = render(<ConsolePage />);
    await waitFor(() =>
      expect(
        view.getAllByRole('button', { name: 'More options' })[0],
      ).toBeInTheDocument(),
    );
    fireEvent.click(view.getAllByRole('button', { name: 'More options' })[0]);
    fireEvent.click(view.getByRole('menuitem', { name: 'Edit description' }));
    fireEvent.change(view.getByPlaceholderText('Story description'), {
      target: { value: 'new description' },
    });
    fireEvent.click(view.getByRole('button', { name: 'Save' }));

    await waitFor(() =>
      expect(view.getByText('new description')).toBeInTheDocument(),
    );
    expect(view.queryByText('old description')).toBeNull();
  });
});
