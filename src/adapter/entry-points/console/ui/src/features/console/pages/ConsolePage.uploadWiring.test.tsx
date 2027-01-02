import { fireEvent, render, waitFor } from '@testing-library/react';
import { ConsolePage } from './ConsolePage';

type UploadResult = {
  fileName: string;
  status: 'uploaded' | 'failed';
  markdown?: string;
  error?: string;
};

const createUploadTestFile = (name: string): File => {
  const file = new File(['content'], name, { type: 'image/png' });
  Object.defineProperty(file, 'arrayBuffer', {
    configurable: true,
    value: async (): Promise<ArrayBuffer> => new ArrayBuffer(0),
  });
  return file;
};

const listItem = (number: number) => ({
  number,
  title: number === 1 ? 'Add serveConsole subcommand' : 'Second task',
  url: `https://github.com/o/r/issues/${number}`,
  repo: 'o/r',
  nameWithOwner: 'o/r',
  projectItemId: `PVTI_${number}`,
  itemId: `PVTI_${number}`,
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
  isClosed: false,
});

const installConsoleFetch = (
  items: ReturnType<typeof listItem>[],
  uploadResults: UploadResult[] | ((fileNames: string[]) => UploadResult[]),
): { commentBodies: string[] } => {
  const commentBodies: string[] = [];
  global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
    const listMatch = url.match(/\/projects\/[^/]+\/([^/]+)\/list\.json/);
    if (listMatch !== null) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          pjcode: 'acme',
          defaultNameWithOwner: 'o/r',
          generatedAt: '2026-06-19T00:00:00.000Z',
          statusOptions: [
            { id: 's1', name: 'Awaiting Workspace', color: 'BLUE' },
          ],
          agentOptions: [
            { id: 'ag1', name: 'developer', color: 'GRAY' },
            { id: 'ag2', name: 'pr-reviewer', color: 'GRAY' },
          ],
          storyOptions: [
            { id: 'st1', name: 'TDPM Console port', color: 'BLUE' },
          ],
          storyColors: { 'TDPM Console port': { color: 'BLUE' } },
          stories: [
            {
              storyName: 'TDPM Console port',
              storyOptionId: 'st1',
              color: 'BLUE',
              openItemCount: items.length,
              storyViewUrl: null,
            },
          ],
          items: listMatch[1] === 'prs' ? items : [],
        }),
      } as Response;
    }
    if (url === '/api/projects') {
      return {
        ok: true,
        status: 200,
        json: async () => ({ pjcodes: ['acme'] }),
      } as Response;
    }
    if (url === '/api/upload') {
      const request = JSON.parse(String(init?.body)) as {
        files: { fileName: string }[];
      };
      const results =
        typeof uploadResults === 'function'
          ? uploadResults(request.files.map(({ fileName }) => fileName))
          : uploadResults;
      return {
        ok: true,
        status: 200,
        json: async () => ({ results }),
      } as Response;
    }
    if (url === '/api/comment') {
      const request = JSON.parse(String(init?.body)) as { body: string };
      commentBodies.push(request.body);
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          comment: {
            id: 1,
            author: 'tester',
            body: request.body,
            createdAt: '2026-06-19T00:00:00.000Z',
          },
        }),
      } as Response;
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({ body: '# body', comments: [] }),
    } as Response;
  }) as unknown as typeof fetch;
  return { commentBodies };
};

const openFirstTask = async (
  view: ReturnType<typeof render>,
): Promise<HTMLTextAreaElement> => {
  await waitFor(() => {
    expect(view.getByText('Add serveConsole subcommand')).toBeInTheDocument();
  });
  fireEvent.click(view.getByText('Add serveConsole subcommand'));
  return (await waitFor(() =>
    view.getByPlaceholderText('Leave a comment…'),
  )) as HTMLTextAreaElement;
};

describe('ConsolePage upload wiring', () => {
  beforeEach(() => {
    localStorage.clear();
    window.history.replaceState({}, '', '/projects/acme/prs?k=token');
  });

  afterEach(() => {
    jest.restoreAllMocks();
    localStorage.clear();
  });

  it('claims a received upload when the typed body restores its uploading placeholder', async () => {
    const { commentBodies } = installConsoleFetch(
      [listItem(1)],
      [
        {
          fileName: 'received.png',
          status: 'uploaded',
          markdown: '![received.png](https://example.test/received)',
        },
      ],
    );
    const view = render(<ConsolePage />);
    const textarea = await openFirstTask(view);

    fireEvent.change(view.getByLabelText('Attach files'), {
      target: { files: [createUploadTestFile('received.png')] },
    });
    await waitFor(() => {
      expect(textarea).toHaveValue(
        expect.stringContaining(
          '![received.png](https://example.test/received)',
        ),
      );
    });
    const typedBody = 'typed text\n\n![uploading received.png]()';
    fireEvent.change(textarea, { target: { value: typedBody } });
    fireEvent.click(view.getByRole('button', { name: 'Comment' }));

    await waitFor(() => {
      expect(commentBodies).toEqual([
        'typed text\n\n![received.png](https://example.test/received)',
      ]);
    });
    expect(view.queryByText(/Comment not posted/)).toBeNull();
  });

  it('uses the unnumbered placeholder after a received upload on the same and another task', async () => {
    installConsoleFetch([listItem(1), listItem(2)], (fileNames) =>
      fileNames.map((fileName) => ({
        fileName,
        status: 'uploaded',
        markdown: `![${fileName}](https://example.test/${fileName})`,
      })),
    );
    const view = render(<ConsolePage />);
    const textarea = await openFirstTask(view);

    fireEvent.change(view.getByLabelText('Attach files'), {
      target: { files: [createUploadTestFile('first.png')] },
    });
    await waitFor(() => {
      expect(textarea).toHaveValue(
        expect.stringContaining('![first.png](https://example.test/first.png)'),
      );
    });
    fireEvent.change(view.getByLabelText('Attach files'), {
      target: { files: [createUploadTestFile('first.png')] },
    });
    await waitFor(() => {
      expect(textarea).toHaveValue(
        expect.stringContaining('![uploading first.png]()'),
      );
    });
    expect(textarea.value).not.toContain('![uploading first.png (2)]()');

    const detailScreen = view.container.querySelector('.console-detail-screen');
    expect(detailScreen).not.toBeNull();
    const touch = (type: string, property: 'touches' | 'changedTouches') => {
      const event = new Event(type, { bubbles: true }) as TouchEvent;
      Object.defineProperty(event, property, {
        value: [{ clientX: 240, clientY: 100 }],
        configurable: true,
      });
      return event;
    };
    detailScreen?.dispatchEvent(touch('touchstart', 'touches'));
    detailScreen?.dispatchEvent(touch('touchmove', 'touches'));
    detailScreen?.dispatchEvent(touch('touchend', 'changedTouches'));
    const otherTextarea = (await waitFor(() =>
      view.getByPlaceholderText('Leave a comment…'),
    )) as HTMLTextAreaElement;
    fireEvent.change(view.getByLabelText('Attach files'), {
      target: { files: [createUploadTestFile('other.png')] },
    });
    await waitFor(() => {
      expect(otherTextarea).toHaveValue(
        expect.stringContaining('![uploading other.png]()'),
      );
    });
    expect(otherTextarea.value).not.toContain('![uploading other.png (2)]()');
  });

  it('keeps the typed failed numbered placeholder and refuses to post the successful sibling image', async () => {
    const { commentBodies } = installConsoleFetch(
      [listItem(1)],
      [
        {
          fileName: 'image.png',
          status: 'uploaded',
          markdown: '![image.png](https://example.test/image)',
        },
        {
          fileName: 'image.png',
          status: 'failed',
          error: 'upload failed',
        },
      ],
    );
    const view = render(<ConsolePage />);
    const textarea = await openFirstTask(view);

    fireEvent.change(view.getByLabelText('Attach files'), {
      target: {
        files: [
          createUploadTestFile('image.png'),
          createUploadTestFile('image.png'),
        ],
      },
    });
    await waitFor(() => {
      expect(textarea).toHaveValue(
        expect.stringContaining('![image.png](https://example.test/image)'),
      );
    });
    const typedBody = 'typed text\n\n![uploading image.png (2)]()';
    fireEvent.change(textarea, { target: { value: typedBody } });
    fireEvent.click(view.getByRole('button', { name: 'Comment' }));

    await waitFor(() => {
      expect(view.getByText(/Comment not posted/)).toBeInTheDocument();
    });
    expect(textarea).toHaveValue(typedBody);
    expect(commentBodies).toHaveLength(0);
    expect(textarea.value).not.toContain(
      '![image.png](https://example.test/image)',
    );
  });
});
