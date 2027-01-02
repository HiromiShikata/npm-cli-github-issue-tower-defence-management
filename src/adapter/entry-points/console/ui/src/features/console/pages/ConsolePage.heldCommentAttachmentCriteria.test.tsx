import 'fake-indexeddb/auto';
import { fireEvent, render, waitFor } from '@testing-library/react';
import { whenPersistedWritesSettled } from '../hooks/consoleActionDelivery';
import { attachmentBlobStore } from '../lib/attachmentBlobStore';
import { durableSubmitQueueStore } from '../lib/durableSubmitQueueStore';
import { ConsolePage } from './ConsolePage';

jest.mock('../lib/navigation', () => ({
  navigateReplace: jest.fn(),
  navigateAssign: jest.fn(),
  navigatePush: jest.fn(),
  navigateReplaceState: jest.fn(),
}));

const HELD_PATTERN =
  /!\[held upload shot\.png\]\(held-attachment:([A-Za-z0-9-]+)\)/;

const SHOT_BYTES = new TextEncoder().encode('shot-bytes');

const shotFile = (): File => {
  const file = new File(['shot-bytes'], 'shot.png', { type: 'image/png' });
  Object.defineProperty(file, 'arrayBuffer', {
    configurable: true,
    value: async (): Promise<ArrayBuffer> => SHOT_BYTES.slice().buffer,
  });
  return file;
};

const listPayload = (tab: string) => ({
  pjcode: 'acme',
  generatedAt: '2026-06-19T00:00:00.000Z',
  statusOptions: [{ id: 's1', name: 'Awaiting Workspace', color: 'BLUE' }],
  agentOptions:
    tab === 'prs'
      ? [
          { id: 'ag1', name: 'developer', color: 'GRAY' },
          { id: 'ag2', name: 'pr-reviewer', color: 'GRAY' },
        ]
      : [],
  storyOptions: [{ id: 'st1', name: 'TDPM Console port', color: 'BLUE' }],
  storyColors: { 'TDPM Console port': { color: 'BLUE' } },
  stories: [
    {
      storyName: 'TDPM Console port',
      storyOptionId: 'st1',
      color: 'BLUE',
      openItemCount: 1,
      storyViewUrl: null,
    },
  ],
  items:
    tab === 'prs'
      ? [
          {
            number: 851,
            title: 'Add serveConsole subcommand',
            url: 'https://github.com/o/r/pull/851',
            repo: 'o/r',
            nameWithOwner: 'o/r',
            projectItemId: 'PVTI_1',
            itemId: 'PVTI_1',
            isPr: true,
            relatedOpenPullRequestUrls: [],
            story: 'TDPM Console port',
            status: 'Awaiting Owner',
            agent: 'developer',
            nextActionDate: null,
            nextActionHour: null,
            dependedIssueUrls: [],
            labels: [],
            createdAt: '2026-06-17T00:00:00.000Z',
          },
        ]
      : tab === 'todo-by-human'
        ? [
            {
              number: 866,
              title: 'Notify finished issue preparation',
              url: 'https://github.com/o/r/issues/866',
              repo: 'o/r',
              nameWithOwner: 'o/r',
              projectItemId: 'PVTI_2',
              itemId: 'PVTI_2',
              isPr: false,
              relatedOpenPullRequestUrls: [],
              story: 'TDPM Console port',
              status: 'Todo by human',
              nextActionDate: null,
              nextActionHour: null,
              dependedIssueUrls: [],
              labels: [],
              createdAt: '2026-06-18T00:00:00.000Z',
            },
          ]
        : [],
});

describe('ConsolePage offline comment attachment (criteria 1, page level)', () => {
  let originalFetch: typeof fetch;

  beforeEach(() => {
    originalFetch = global.fetch;
    localStorage.clear();
    window.history.replaceState({}, '', '/projects/acme/prs?k=token');
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it('holds an image attached while offline and holds the comment in the offline queue', async () => {
    const uploadRequests: string[] = [];
    global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
      if (url === '/api/upload-chunk-status') {
        return new Response('{}', {
          status: 404,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (init?.method === 'POST') {
        throw new TypeError('Failed to fetch');
      }
      if (url === '/api/connectivity') {
        throw new TypeError('Failed to fetch');
      }
      if (url === '/api/upload') {
        uploadRequests.push(url);
        throw new TypeError('Failed to fetch');
      }
      const listMatch = url.match(/\/projects\/[^/]+\/([^/]+)\/list\.json/);
      if (listMatch !== null) {
        return {
          ok: true,
          status: 200,
          json: async () => listPayload(listMatch[1] ?? ''),
        };
      }
      if (url === '/api/projects') {
        return {
          ok: true,
          status: 200,
          json: async () => ({ pjcodes: ['acme'] }),
        };
      }
      if (url.startsWith('/api/projectreadmeconfig')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ maximumPreparingIssuesCount: 3 }),
        };
      }
      return { ok: true, status: 200, json: async () => ({}) };
    }) as unknown as typeof fetch;

    const rendered = render(<ConsolePage />);
    const composerTextarea = (): HTMLTextAreaElement =>
      rendered.getByPlaceholderText('Leave a comment…') as HTMLTextAreaElement;
    await waitFor(() => {
      expect(
        rendered.getByText('Add serveConsole subcommand'),
      ).toBeInTheDocument();
    });
    fireEvent.click(rendered.getByText('Add serveConsole subcommand'));
    await waitFor(() => {
      expect(composerTextarea()).toBeInTheDocument();
    });
    fireEvent.change(composerTextarea(), { target: { value: 'first' } });
    fireEvent.click(rendered.getByText('Comment'));
    await waitFor(async () => {
      await whenPersistedWritesSettled();
      expect((await durableSubmitQueueStore.listActions()).length).toBe(1);
    });
    await waitFor(() => {
      expect(composerTextarea().value).toBe('');
    });
    fireEvent.change(composerTextarea(), { target: { value: 'more' } });
    fireEvent.change(rendered.getByLabelText('Attach files'), {
      target: { files: [shotFile()] },
    });

    await waitFor(() => {
      expect(composerTextarea().value).toMatch(HELD_PATTERN);
    });
    expect({
      uploadRequests,
      hasUploadingPlaceholder: composerTextarea().value.includes('![uploading'),
    }).toEqual({ uploadRequests: [], hasUploadingPlaceholder: false });
    const heldId = composerTextarea().value.match(HELD_PATTERN)?.[1] ?? '';
    const [stored] = await attachmentBlobStore.loadAttachments(heldId, 1);
    expect(stored?.name).toBe('shot.png');

    fireEvent.click(rendered.getByText('Comment'));

    await waitFor(async () => {
      await whenPersistedWritesSettled();
      const queuedBodies = (await durableSubmitQueueStore.listActions()).map(
        (action) => String(action.requestBody.body),
      );
      expect(
        queuedBodies.some(
          (body) =>
            body.includes('more') && body.includes(`held-attachment:${heldId}`),
        ),
      ).toBe(true);
    });
    await waitFor(() => {
      expect(composerTextarea().value).toBe('');
    });
    expect(uploadRequests).toEqual([]);
    rendered.unmount();
  });
});
