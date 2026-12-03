import { fireEvent, render, waitFor } from '@testing-library/react';
import type { ConsoleComment } from '../../logic/types';
import { ConsoleCommentComposer } from './ConsoleCommentComposer';

const submitComment = async (body: string): Promise<ConsoleComment> => ({
  id: 1,
  author: 'HiromiShikata',
  body,
  createdAt: '2026-06-19T11:58:00.000Z',
});

describe('ConsoleCommentComposer held attachment', () => {
  it('keeps a held attachment as a placeholder that does not block the comment', async () => {
    const file = new File(['first'], 'first.png', { type: 'image/png' });
    const onSubmit = jest.fn(submitComment);
    const onUploadFile = jest.fn(
      async (): Promise<string> =>
        JSON.stringify([
          {
            fileName: 'first.png',
            status: 'held',
            markdown: '![held upload first.png](held-attachment:h-1)',
          },
        ]),
    );
    const { getByLabelText, getByPlaceholderText, getByText, queryByText } =
      render(
        <ConsoleCommentComposer
          initiallyOpen
          onSubmit={onSubmit}
          onUploadFile={onUploadFile}
        />,
      );
    fireEvent.change(getByLabelText('Attach files'), {
      target: { files: [file] },
    });

    const textarea = getByPlaceholderText('Leave a comment…') as HTMLTextAreaElement;
    await waitFor(() => {
      expect(textarea.value).toContain(
        '![held upload first.png](held-attachment:h-1)',
      );
    });
    expect(textarea.value).not.toContain('![uploading');
    expect(queryByText(/Failed|failed/)).toBeNull();

    fireEvent.click(getByText('Comment'));

    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalledWith(
        '![held upload first.png](held-attachment:h-1)',
      );
    });
  });

  it('clears the held draft once a Comment press is held offline', async () => {
    const file = new File(['first'], 'first.png', { type: 'image/png' });
    const onSubmit = jest.fn(async () => 'held_offline' as const);
    const onUploadFile = jest.fn(
      async (): Promise<string> =>
        JSON.stringify([
          {
            fileName: 'first.png',
            status: 'held',
            markdown: '![held upload first.png](held-attachment:h-1)',
          },
        ]),
    );
    const { getByLabelText, getByPlaceholderText, getByText } = render(
      <ConsoleCommentComposer
        initiallyOpen
        onSubmit={onSubmit}
        onUploadFile={onUploadFile}
      />,
    );
    fireEvent.change(getByLabelText('Attach files'), {
      target: { files: [file] },
    });
    const textarea = getByPlaceholderText('Leave a comment…') as HTMLTextAreaElement;
    await waitFor(() => {
      expect(textarea.value).toContain('held-attachment:h-1');
    });

    fireEvent.click(getByText('Comment'));

    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalledTimes(1);
      expect(textarea.value).toBe('');
    });
  });
});
