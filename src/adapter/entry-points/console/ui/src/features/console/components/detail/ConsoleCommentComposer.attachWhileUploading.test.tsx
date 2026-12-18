import { act, fireEvent, render, waitFor } from '@testing-library/react';
import type { ConsoleComment } from '../../logic/types';
import { ConsoleCommentComposer } from './ConsoleCommentComposer';

const submitComment = async (body: string): Promise<ConsoleComment> => ({
  id: 1,
  author: 'HiromiShikata',
  body,
  createdAt: '2026-06-19T11:58:00.000Z',
});

describe('ConsoleCommentComposer attaching files while an upload is in progress', () => {
  it('keeps the attach button enabled and uploads an additional file chosen during an upload', async () => {
    const firstFile = new File(['first'], 'first.png', { type: 'image/png' });
    const secondFile = new File(['second'], 'second.png', {
      type: 'image/png',
    });
    const resolvers: ((markdown: string) => void)[] = [];
    const uploadFiles = jest.fn(
      (_files: File | File[]): Promise<string> =>
        new Promise<string>((resolve) => {
          resolvers.push((markdown) => resolve(markdown));
        }),
    );
    const { getByLabelText, getByPlaceholderText, getByText } = render(
      <ConsoleCommentComposer
        initiallyOpen
        onSubmit={submitComment}
        onUploadFile={uploadFiles}
      />,
    );
    const textarea = getByPlaceholderText('Leave a comment…');

    fireEvent.change(getByLabelText('Attach files'), {
      target: { files: [firstFile] },
    });
    await waitFor(() => {
      expect(uploadFiles).toHaveBeenCalledTimes(1);
    });
    expect(getByText('📎 Attach files').closest('button')).not.toBeDisabled();

    fireEvent.change(getByLabelText('Attach files'), {
      target: { files: [secondFile] },
    });
    await waitFor(() => {
      expect(uploadFiles).toHaveBeenCalledTimes(2);
    });
    expect(uploadFiles).toHaveBeenLastCalledWith(secondFile);

    await act(async () => {
      resolvers[0]('![first.png](https://github.com/user-attachments/first)');
    });
    expect(getByText('Uploading second.png…')).toBeTruthy();

    await act(async () => {
      resolvers[1]('![second.png](https://github.com/user-attachments/second)');
    });

    await waitFor(() => {
      const value = (textarea as HTMLTextAreaElement).value;
      expect(value).toContain(
        '![first.png](https://github.com/user-attachments/first)',
      );
      expect(value).toContain(
        '![second.png](https://github.com/user-attachments/second)',
      );
      expect(value).not.toContain('uploading');
    });
  });

  it('keeps a failure visible when another upload started during it succeeds afterwards', async () => {
    const firstFile = new File(['first'], 'first.png', { type: 'image/png' });
    const secondFile = new File(['second'], 'second.png', {
      type: 'image/png',
    });
    const resolvers: ((markdown: string) => void)[] = [];
    const uploadFiles = jest.fn(
      (_files: File | File[]): Promise<string> =>
        new Promise<string>((resolve) => {
          resolvers.push((markdown) => resolve(markdown));
        }),
    );
    const { getByLabelText, findByRole } = render(
      <ConsoleCommentComposer
        initiallyOpen
        onSubmit={submitComment}
        onUploadFile={uploadFiles}
      />,
    );

    fireEvent.change(getByLabelText('Attach files'), {
      target: { files: [firstFile] },
    });
    fireEvent.change(getByLabelText('Attach files'), {
      target: { files: [secondFile] },
    });
    await waitFor(() => {
      expect(uploadFiles).toHaveBeenCalledTimes(2);
    });

    await act(async () => {
      resolvers[0](
        JSON.stringify([
          { fileName: 'first.png', status: 'failed', error: 'first failed' },
        ]),
      );
    });
    expect((await findByRole('alert')).textContent).toContain('first failed');

    await act(async () => {
      resolvers[1]('![second.png](https://github.com/user-attachments/second)');
    });
    expect((await findByRole('alert')).textContent).toContain('first failed');
  });

  it('keeps both links of two same-named uploads when the post fails after they finished during the post', async () => {
    const resolvers: ((markdown: string) => void)[] = [];
    const uploadFiles = jest.fn(
      (_files: File | File[]): Promise<string> =>
        new Promise<string>((resolve) => {
          resolvers.push(resolve);
        }),
    );
    let rejectPost!: (cause: Error) => void;
    const onSubmit = jest.fn(
      (_body: string): Promise<ConsoleComment> =>
        new Promise<ConsoleComment>((_resolve, reject) => {
          rejectPost = reject;
        }),
    );
    const { getByLabelText, getByPlaceholderText, getByRole } = render(
      <ConsoleCommentComposer
        initiallyOpen
        onSubmit={onSubmit}
        onUploadFile={uploadFiles}
      />,
    );
    const attach = (): void => {
      fireEvent.change(getByLabelText('Attach files'), {
        target: {
          files: [new File(['binary'], 'image.png', { type: 'image/png' })],
        },
      });
    };
    attach();
    attach();
    await waitFor(() => {
      expect(uploadFiles).toHaveBeenCalledTimes(2);
    });
    fireEvent.click(getByRole('button', { name: 'Comment' }));
    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalledTimes(1);
    });

    await act(async () => {
      resolvers[0]('![image](https://example.test/first)');
      resolvers[1]('![image](https://example.test/second)');
    });
    await act(async () => {
      rejectPost(new Error('post failed'));
    });

    await waitFor(() => {
      const value = (
        getByPlaceholderText('Leave a comment…') as HTMLTextAreaElement
      ).value;
      expect(value).toContain('![image](https://example.test/first)');
      expect(value).toContain('![image](https://example.test/second)');
      expect(value).not.toContain('uploading');
    });
  });

  it('keeps the link of an upload that finished during a post out of a same-named attachment added after the post', async () => {
    const resolvers: ((markdown: string) => void)[] = [];
    const uploadFiles = jest.fn(
      (_files: File | File[]): Promise<string> =>
        new Promise<string>((resolve) => {
          resolvers.push(resolve);
        }),
    );
    let resolvePost!: (value: ConsoleComment) => void;
    const onSubmit = jest.fn(
      (_body: string): Promise<ConsoleComment> =>
        new Promise<ConsoleComment>((resolve) => {
          resolvePost = resolve;
        }),
    );
    const { getByLabelText, getByPlaceholderText, getByRole } = render(
      <ConsoleCommentComposer
        initiallyOpen
        onSubmit={onSubmit}
        onUploadFile={uploadFiles}
      />,
    );
    const attach = (): void => {
      fireEvent.change(getByLabelText('Attach files'), {
        target: {
          files: [new File(['binary'], 'image.png', { type: 'image/png' })],
        },
      });
    };
    const currentDraft = (): string =>
      (getByPlaceholderText('Leave a comment…') as HTMLTextAreaElement).value;
    attach();
    await waitFor(() => {
      expect(uploadFiles).toHaveBeenCalledTimes(1);
    });
    fireEvent.click(getByRole('button', { name: 'Comment' }));
    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalledTimes(1);
    });
    attach();
    await waitFor(() => {
      expect(uploadFiles).toHaveBeenCalledTimes(2);
    });

    await act(async () => {
      resolvers[0]('![image](https://example.test/submitted)');
    });
    expect(currentDraft()).not.toContain('https://example.test/submitted');

    await act(async () => {
      resolvePost({
        id: 2,
        author: 'HiromiShikata',
        body: 'posted',
        createdAt: '2026-06-19T11:58:00.000Z',
      });
    });
    await act(async () => {
      resolvers[1]('![image](https://example.test/added)');
    });

    await waitFor(() => {
      expect(currentDraft()).toBe(
        '\n\n\n![image](https://example.test/added)\n',
      );
    });
  });

  it('restores the link of an upload whose file name contains a closing bracket when the post fails', async () => {
    let resolveUpload!: (markdown: string) => void;
    const uploadFiles = jest.fn(
      (_files: File | File[]): Promise<string> =>
        new Promise<string>((resolve) => {
          resolveUpload = resolve;
        }),
    );
    let rejectPost!: (cause: Error) => void;
    const onSubmit = jest.fn(
      (_body: string): Promise<ConsoleComment> =>
        new Promise<ConsoleComment>((_resolve, reject) => {
          rejectPost = reject;
        }),
    );
    const { getByLabelText, getByPlaceholderText, getByRole } = render(
      <ConsoleCommentComposer
        initiallyOpen
        onSubmit={onSubmit}
        onUploadFile={uploadFiles}
      />,
    );
    fireEvent.change(getByLabelText('Attach files'), {
      target: {
        files: [new File(['binary'], 'photo[1].png', { type: 'image/png' })],
      },
    });
    await waitFor(() => {
      expect(uploadFiles).toHaveBeenCalledTimes(1);
    });
    fireEvent.click(getByRole('button', { name: 'Comment' }));
    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalledTimes(1);
    });
    await act(async () => {
      resolveUpload('![photo](https://example.test/photo)');
    });
    await act(async () => {
      rejectPost(new Error('post failed'));
    });

    await waitFor(() => {
      const value = (
        getByPlaceholderText('Leave a comment…') as HTMLTextAreaElement
      ).value;
      expect(value).toContain('![photo](https://example.test/photo)');
      expect(value).not.toContain('uploading');
    });
  });

  it('places each same-named link at its own placeholder when the later upload finishes first', async () => {
    const resolvers: ((markdown: string) => void)[] = [];
    const uploadFiles = jest.fn(
      (_files: File | File[]): Promise<string> =>
        new Promise<string>((resolve) => {
          resolvers.push(resolve);
        }),
    );
    const { getByLabelText, getByPlaceholderText } = render(
      <ConsoleCommentComposer
        initiallyOpen
        onSubmit={submitComment}
        onUploadFile={uploadFiles}
      />,
    );
    const attach = (): void => {
      fireEvent.change(getByLabelText('Attach files'), {
        target: {
          files: [new File(['binary'], 'image.png', { type: 'image/png' })],
        },
      });
    };
    attach();
    attach();
    await waitFor(() => {
      expect(uploadFiles).toHaveBeenCalledTimes(2);
    });
    await act(async () => {
      resolvers[1]('![image](https://example.test/second)');
    });
    await act(async () => {
      resolvers[0]('![image](https://example.test/first)');
    });
    await waitFor(() => {
      expect(
        (getByPlaceholderText('Leave a comment…') as HTMLTextAreaElement).value,
      ).toBe(
        '\n\n\n![image](https://example.test/first)\n![image](https://example.test/second)\n',
      );
    });
  });

  it('does not remove a same-named placeholder added after a submit when an earlier upload fails', async () => {
    const resolvers: ((markdown: string) => void)[] = [];
    const uploadFiles = jest.fn(
      (_files: File | File[]): Promise<string> =>
        new Promise<string>((resolve) => {
          resolvers.push(resolve);
        }),
    );
    let resolvePost!: (value: ConsoleComment) => void;
    const onSubmit = jest.fn(
      (_body: string): Promise<ConsoleComment> =>
        new Promise<ConsoleComment>((resolve) => {
          resolvePost = resolve;
        }),
    );
    const { getByLabelText, getByPlaceholderText, getByRole } = render(
      <ConsoleCommentComposer
        initiallyOpen
        onSubmit={onSubmit}
        onUploadFile={uploadFiles}
      />,
    );
    const attach = (): void => {
      fireEvent.change(getByLabelText('Attach files'), {
        target: {
          files: [new File(['binary'], 'image.png', { type: 'image/png' })],
        },
      });
    };
    attach();
    await waitFor(() => {
      expect(uploadFiles).toHaveBeenCalledTimes(1);
    });
    fireEvent.click(getByRole('button', { name: 'Comment' }));
    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalledTimes(1);
    });
    attach();
    await waitFor(() => {
      expect(uploadFiles).toHaveBeenCalledTimes(2);
    });
    await act(async () => {
      resolvers[0](JSON.stringify([{ status: 'failed', error: 'boom' }]));
    });
    await act(async () => {
      resolvers[1]('![image](https://example.test/added)');
    });
    await act(async () => {
      resolvePost({
        id: 3,
        author: 'HiromiShikata',
        body: 'posted',
        createdAt: '2026-06-19T11:58:00.000Z',
      });
    });
    await waitFor(() => {
      expect(
        (getByPlaceholderText('Leave a comment…') as HTMLTextAreaElement).value,
      ).toBe('\n\n\n![image](https://example.test/added)\n');
    });
  });

  it('gives the link of a later same-named upload its own placeholder when an earlier one fails during the post and the post then fails', async () => {
    const resolvers: ((markdown: string) => void)[] = [];
    const uploadFiles = jest.fn(
      (_files: File | File[]): Promise<string> =>
        new Promise<string>((resolve) => {
          resolvers.push(resolve);
        }),
    );
    let rejectPost!: (reason: Error) => void;
    const onSubmit = jest.fn(
      (_body: string): Promise<ConsoleComment> =>
        new Promise<ConsoleComment>((_resolve, reject) => {
          rejectPost = reject;
        }),
    );
    const { getByLabelText, getByPlaceholderText, getByRole } = render(
      <ConsoleCommentComposer
        initiallyOpen
        onSubmit={onSubmit}
        onUploadFile={uploadFiles}
      />,
    );
    const attach = (): void => {
      fireEvent.change(getByLabelText('Attach files'), {
        target: {
          files: [new File(['binary'], 'image.png', { type: 'image/png' })],
        },
      });
    };
    attach();
    attach();
    await waitFor(() => {
      expect(uploadFiles).toHaveBeenCalledTimes(2);
    });
    fireEvent.click(getByRole('button', { name: 'Comment' }));
    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalledTimes(1);
    });
    await act(async () => {
      resolvers[0](JSON.stringify([{ status: 'failed', error: 'boom' }]));
    });
    await act(async () => {
      resolvers[1]('![image](https://example.test/second)');
    });
    await act(async () => {
      rejectPost(new Error('post failed'));
    });
    await waitFor(() => {
      const value = (
        getByPlaceholderText('Leave a comment…') as HTMLTextAreaElement
      ).value;
      expect(value).not.toContain('uploading');
      expect(value.trim()).toBe('![image](https://example.test/second)');
    });
  });
});
