import { fireEvent, render, waitFor } from '@testing-library/react';
import type { ConsoleComment } from '../../logic/types';
import { ConsoleCommentComposer } from './ConsoleCommentComposer';

const submitComment = async (body: string): Promise<ConsoleComment> => ({
  id: 1,
  author: 'HiromiShikata',
  body,
  createdAt: '2026-12-19T00:00:00.000Z',
});

describe('ConsoleCommentComposer same-name concurrent upload failure', () => {
  it('removes only the failed upload placeholder', async () => {
    let resolveFirst!: (value: string) => void;
    let rejectSecond!: (cause: Error) => void;
    const uploadFiles = jest
      .fn<Promise<string>, [File | File[]]>()
      .mockReturnValueOnce(
        new Promise<string>((resolve) => {
          resolveFirst = resolve;
        }),
      )
      .mockReturnValueOnce(
        new Promise<string>((_resolve, reject) => {
          rejectSecond = reject;
        }),
      );
    const { getByLabelText, getByPlaceholderText } = render(
      <ConsoleCommentComposer
        initiallyOpen
        onSubmit={submitComment}
        onUploadFile={uploadFiles}
      />,
    );
    const first = new File(['first'], 'same.png', { type: 'image/png' });
    const second = new File(['second'], 'same.png', { type: 'image/png' });
    fireEvent.change(getByLabelText('Attach files'), {
      target: { files: [first] },
    });
    fireEvent.change(getByLabelText('Attach files'), {
      target: { files: [second] },
    });
    await waitFor(() => expect(uploadFiles).toHaveBeenCalledTimes(2));
    rejectSecond(new Error('second failed'));
    resolveFirst('![first](https://example.test/first)');
    await waitFor(() => {
      expect(getByPlaceholderText('Leave a comment…')).toHaveValue(
        expect.stringContaining('![first](https://example.test/first)'),
      );
      expect(getByPlaceholderText('Leave a comment…')).not.toHaveValue(
        expect.stringContaining('uploading'),
      );
    });
  });
});
