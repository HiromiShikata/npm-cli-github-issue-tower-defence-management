import { act, fireEvent, render, waitFor } from '@testing-library/react';
import { IDBFactory } from 'fake-indexeddb';
import { uploadOrHoldAttachments } from '../../hooks/heldAttachments';
import {
  type AttachmentBlobStore,
  createAttachmentBlobStore,
} from '../../lib/attachmentBlobStore';
import type { ConsoleComment } from '../../logic/types';
import {
  ConsoleCommentComposer,
  type ConsoleCommentSubmitResult,
} from './ConsoleCommentComposer';

const TEXTAREA_PLACEHOLDER = 'Leave a comment…';
const HELD_MARKDOWN = '![held upload shot.png](held-attachment:held-shot-1)';
const HELD_MARKDOWN_PATTERN =
  /!\[held upload shot\.png\]\(held-attachment:[A-Za-z0-9-]+\)/;
const UPLOADED_MARKDOWN =
  '![shot.png](https://github.com/user-attachments/assets/9f0b1c3d)';

const postedComment = (body: string): ConsoleComment => ({
  id: 1,
  author: 'HiromiShikata',
  body,
  createdAt: '2026-06-19T11:58:00.000Z',
});

const readText = (blob: Blob): Promise<string> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsText(blob);
  });

const uploadResultJson = (
  results: {
    fileName: string;
    status: 'uploaded' | 'held' | 'failed';
    markdown?: string;
    error?: string;
  }[],
): string => JSON.stringify(results);

type RenderOptions = {
  online: boolean;
  store: AttachmentBlobStore;
  createId: () => string;
  uploadFiles: (files: File | File[]) => Promise<string>;
  onSubmit: (body: string) => Promise<ConsoleCommentSubmitResult>;
};

const renderComposer = (options: RenderOptions) => {
  const onUploadFile = (files: File | File[]): Promise<string> =>
    uploadOrHoldAttachments({
      files,
      online: options.online,
      uploadFiles: options.uploadFiles,
      store: options.store,
      createId: options.createId,
    });
  const rendered = render(
    <ConsoleCommentComposer
      initiallyOpen
      onSubmit={options.onSubmit}
      onUploadFile={onUploadFile}
    />,
  );
  return {
    ...rendered,
    textarea: rendered.getByPlaceholderText(
      TEXTAREA_PLACEHOLDER,
    ) as HTMLTextAreaElement,
    picker: rendered.getByLabelText('Attach files') as HTMLInputElement,
  };
};

const shotFile = (): File =>
  new File(['shot-bytes'], 'shot.png', { type: 'image/png' });

const attachMethods: {
  method: string;
  attach: (
    textarea: HTMLTextAreaElement,
    picker: HTMLInputElement,
    file: File,
  ) => void;
}[] = [
  {
    method: 'file picker',
    attach: (_textarea, picker, file) => {
      fireEvent.change(picker, { target: { files: [file] } });
    },
  },
  {
    method: 'drop',
    attach: (textarea, _picker, file) => {
      fireEvent.drop(textarea, { dataTransfer: { files: [file] } });
    },
  },
  {
    method: 'paste',
    attach: (textarea, _picker, file) => {
      fireEvent.paste(textarea, { clipboardData: { files: [file] } });
    },
  },
];

describe('ConsoleCommentComposer offline attachment (criteria 1)', () => {
  it('holds each attached image in browser storage, keeps a held reference in the draft, and clears the composer after holding the comment', async () => {
    for (const { method, attach } of attachMethods) {
      const factory = new IDBFactory();
      const store = createAttachmentBlobStore(() => factory);
      const uploadFiles = jest.fn(async (): Promise<string> => {
        throw new TypeError('Failed to fetch');
      });
      const onSubmit = jest.fn(
        async (): Promise<ConsoleCommentSubmitResult> => 'held_offline',
      );
      const rendered = renderComposer({
        online: false,
        store,
        createId: () => 'held-shot-1',
        uploadFiles,
        onSubmit,
      });

      attach(rendered.textarea, rendered.picker, shotFile());

      await waitFor(() => {
        expect(rendered.textarea.value).toContain(HELD_MARKDOWN);
      });
      expect({
        method,
        hasHeldReference: rendered.textarea.value.includes(HELD_MARKDOWN),
        hasUploadingPlaceholder:
          rendered.textarea.value.includes('![uploading'),
      }).toEqual({
        method,
        hasHeldReference: true,
        hasUploadingPlaceholder: false,
      });
      expect(uploadFiles).not.toHaveBeenCalled();

      const reloadedStore = createAttachmentBlobStore(() => factory);
      const [stored] = await reloadedStore.loadAttachments('held-shot-1', 1);
      expect(stored?.name).toBe('shot.png');
      expect(stored?.type).toBe('image/png');
      expect(stored === undefined ? '' : await readText(stored)).toBe(
        'shot-bytes',
      );

      fireEvent.click(rendered.getByText('Comment'));

      await waitFor(() => {
        expect(rendered.textarea.value).toBe('');
      });
      expect(onSubmit).toHaveBeenCalledTimes(1);
      expect(onSubmit).toHaveBeenCalledWith(HELD_MARKDOWN);
      rendered.unmount();
    }
  });

  it('shows the storage error, removes the placeholder, and does not submit when the file cannot be held', async () => {
    const store = createAttachmentBlobStore(() => null);
    const onSubmit = jest.fn(
      async (): Promise<ConsoleCommentSubmitResult> => 'held_offline',
    );
    const rendered = renderComposer({
      online: false,
      store,
      createId: () => 'held-shot-1',
      uploadFiles: jest.fn(async (): Promise<string> => ''),
      onSubmit,
    });

    fireEvent.change(rendered.picker, { target: { files: [shotFile()] } });

    await waitFor(() => {
      expect(rendered.getByRole('alert')).toHaveTextContent(
        'Upload failed: This browser does not provide IndexedDB, so attachments cannot be saved.',
      );
    });
    expect(rendered.textarea.value).toBe('');
    expect(onSubmit).not.toHaveBeenCalled();
  });
});

describe('ConsoleCommentComposer online attachment (criteria 4)', () => {
  it('uploads immediately and inserts the returned markdown without holding the file', async () => {
    const store: AttachmentBlobStore = {
      putAttachments: jest.fn(async () => undefined),
      loadAttachments: jest.fn(async () => []),
      deleteAttachments: jest.fn(async () => undefined),
    };
    const createId = jest.fn(() => 'unused');
    const uploadFiles = jest.fn(async (): Promise<string> =>
      uploadResultJson([
        {
          fileName: 'shot.png',
          status: 'uploaded',
          markdown: UPLOADED_MARKDOWN,
        },
      ]),
    );
    const rendered = renderComposer({
      online: true,
      store,
      createId,
      uploadFiles,
      onSubmit: jest.fn(async () => postedComment('unused')),
    });

    fireEvent.change(rendered.picker, { target: { files: [shotFile()] } });

    await waitFor(() => {
      expect(rendered.textarea.value).toContain(UPLOADED_MARKDOWN);
    });
    expect(rendered.textarea.value).not.toContain('![uploading');
    expect(rendered.textarea.value).not.toContain('held-attachment');
    expect(uploadFiles).toHaveBeenCalledTimes(1);
    expect(createId).not.toHaveBeenCalled();
    expect(store.putAttachments).not.toHaveBeenCalled();
  });

  it.each([
    {
      label: 'a network failure holds the file for later delivery',
      uploadFiles: async (): Promise<string> => {
        throw new TypeError('Failed to fetch');
      },
      expectedAlert: null,
      expectsHeldFile: true,
    },
    {
      label: 'a server rejection removes the placeholder and shows the error',
      uploadFiles: async (): Promise<string> => {
        throw new Error('HTTP 500 Internal Server Error');
      },
      expectedAlert: 'Upload failed: HTTP 500 Internal Server Error',
      expectsHeldFile: false,
    },
    {
      label:
        'a per-file failure result removes the placeholder and shows its error',
      uploadFiles: async (): Promise<string> =>
        uploadResultJson([
          { fileName: 'shot.png', status: 'failed', error: 'file too large' },
        ]),
      expectedAlert: 'Upload failed: file too large',
      expectsHeldFile: false,
    },
  ])(
    'online upload error path: $label',
    async ({ uploadFiles, expectedAlert, expectsHeldFile }) => {
      const factory = new IDBFactory();
      const store = createAttachmentBlobStore(() => factory);
      const rendered = renderComposer({
        online: true,
        store,
        createId: () => 'held-shot-1',
        uploadFiles: jest.fn(uploadFiles),
        onSubmit: jest.fn(async () => postedComment('unused')),
      });

      fireEvent.change(rendered.picker, { target: { files: [shotFile()] } });

      await waitFor(() => {
        if (expectedAlert !== null) {
          expect(rendered.getByRole('alert')).toHaveTextContent(expectedAlert);
        } else {
          expect(rendered.textarea.value).toMatch(HELD_MARKDOWN_PATTERN);
        }
      });
      if (expectsHeldFile) {
        const [stored] = await store.loadAttachments('held-shot-1', 1);
        expect(stored?.name).toBe('shot.png');
      } else {
        expect(rendered.textarea.value).toBe('');
        await expect(store.loadAttachments('held-shot-1', 1)).rejects.toThrow();
      }
      expect(rendered.textarea.value).not.toContain('![uploading');
      rendered.unmount();
    },
  );

  it.each([
    { label: 'no surrounding whitespace', draft: 'hi', expectedBody: 'hi' },
    { label: 'spaces around', draft: '  hi  ', expectedBody: 'hi' },
    { label: 'newlines before', draft: '\n\nhi\n', expectedBody: 'hi' },
    {
      label: 'mixed whitespace around',
      draft: '\n  hi \n\n\n',
      expectedBody: 'hi',
    },
    {
      label: 'uploaded markdown surrounded by newlines',
      draft: `\n${UPLOADED_MARKDOWN}\n\n`,
      expectedBody: UPLOADED_MARKDOWN,
    },
  ])(
    'clears the composer after a successful post ($label)',
    async ({ draft, expectedBody }) => {
      const onSubmit = jest.fn(async () => postedComment(expectedBody));
      const rendered = renderComposer({
        online: true,
        store: createAttachmentBlobStore(() => new IDBFactory()),
        createId: () => 'unused',
        uploadFiles: jest.fn(async (): Promise<string> => ''),
        onSubmit,
      });

      fireEvent.change(rendered.textarea, { target: { value: draft } });
      fireEvent.click(rendered.getByText('Comment'));

      await waitFor(() => {
        expect(rendered.textarea.value).toBe('');
      });
      expect(onSubmit).toHaveBeenCalledTimes(1);
      expect(onSubmit).toHaveBeenCalledWith(expectedBody);
      rendered.unmount();
    },
  );

  it('preserves a draft the user edited while the post was pending', async () => {
    let resolvePost: (comment: ConsoleComment) => void = () => undefined;
    const onSubmit = jest.fn(
      () =>
        new Promise<ConsoleComment>((resolve) => {
          resolvePost = resolve;
        }),
    );
    const rendered = renderComposer({
      online: true,
      store: createAttachmentBlobStore(() => new IDBFactory()),
      createId: () => 'unused',
      uploadFiles: jest.fn(async (): Promise<string> => ''),
      onSubmit,
    });

    fireEvent.change(rendered.textarea, { target: { value: 'Hello' } });
    fireEvent.click(rendered.getByText('Comment'));
    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalledWith('Hello');
    });
    fireEvent.change(rendered.textarea, {
      target: { value: 'Hello, and one more thing' },
    });
    await act(async () => {
      resolvePost(postedComment('Hello'));
    });

    await waitFor(() => {
      expect(rendered.queryByText('Posting…')).toBeNull();
    });
    expect(rendered.textarea.value).toBe('Hello, and one more thing');
    rendered.unmount();
  });

  it('keeps the draft and shows the error when the post fails', async () => {
    const rendered = renderComposer({
      online: true,
      store: createAttachmentBlobStore(() => new IDBFactory()),
      createId: () => 'unused',
      uploadFiles: jest.fn(async (): Promise<string> => ''),
      onSubmit: jest.fn(async (): Promise<ConsoleCommentSubmitResult> => {
        throw new Error('network down');
      }),
    });

    fireEvent.change(rendered.textarea, { target: { value: 'Hello' } });
    fireEvent.click(rendered.getByText('Comment'));

    await waitFor(() => {
      expect(rendered.getByRole('alert')).toHaveTextContent(
        'Failed: network down',
      );
    });
    expect(rendered.textarea.value).toBe('Hello');
    rendered.unmount();
  });
});
