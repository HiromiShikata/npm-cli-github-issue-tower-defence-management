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
});
