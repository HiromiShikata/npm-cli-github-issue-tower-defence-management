import { fireEvent, render, waitFor } from '@testing-library/react';
import type { ConsoleComment } from '../../logic/types';
import { ConsoleCommentComposer } from './ConsoleCommentComposer';

const submitComment = async (body: string): Promise<ConsoleComment> => ({
  id: 1,
  author: 'HiromiShikata',
  body,
  createdAt: '2026-06-19T11:58:00.000Z',
});

describe('ConsoleCommentComposer stale initial draft', () => {
  it('preserves typed text when a stale initial draft is supplied before submit', async () => {
    const onSubmit = jest.fn(submitComment);
    const { getByPlaceholderText, getByRole, rerender } = render(
      <ConsoleCommentComposer
        initiallyOpen
        initialDraft="original"
        onSubmit={onSubmit}
      />,
    );
    const textarea = getByPlaceholderText('Leave a comment…');

    fireEvent.change(textarea, { target: { value: 'more' } });
    rerender(
      <ConsoleCommentComposer
        initiallyOpen
        initialDraft=""
        onSubmit={onSubmit}
      />,
    );

    expect(textarea).toHaveValue('more');
    fireEvent.click(getByRole('button', { name: 'Comment' }));

    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalledWith(expect.stringContaining('more'));
    });
  });

  it('preserves typed text when a stale initial draft is supplied before a held attachment', async () => {
    const file = new File(['first'], 'first.png', { type: 'image/png' });
    const onSubmit = jest.fn(submitComment);
    const onUploadFile = jest.fn(async (): Promise<string> =>
      JSON.stringify([
        {
          fileName: 'first.png',
          status: 'held',
          markdown: '![held upload first.png](held-attachment:h-1)',
        },
      ]),
    );
    const { getByLabelText, getByPlaceholderText, getByRole, rerender } =
      render(
        <ConsoleCommentComposer
          initiallyOpen
          initialDraft="original"
          onSubmit={onSubmit}
          onUploadFile={onUploadFile}
        />,
      );
    const textarea = getByPlaceholderText('Leave a comment…');

    fireEvent.change(textarea, { target: { value: 'more' } });
    rerender(
      <ConsoleCommentComposer
        initiallyOpen
        initialDraft=""
        onSubmit={onSubmit}
        onUploadFile={onUploadFile}
      />,
    );
    fireEvent.change(getByLabelText('Attach files'), {
      target: { files: [file] },
    });

    await waitFor(() => {
      expect((textarea as HTMLTextAreaElement).value).toContain('more');
      expect((textarea as HTMLTextAreaElement).value).toContain(
        'held-attachment:h-1',
      );
    });
    fireEvent.click(getByRole('button', { name: 'Comment' }));

    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalledWith(expect.stringContaining('more'));
    });
  });

  it('shows a new initial draft when the composer has not been edited', () => {
    const onSubmit = jest.fn(submitComment);
    const { getByPlaceholderText, rerender } = render(
      <ConsoleCommentComposer
        initiallyOpen
        initialDraft="original"
        onSubmit={onSubmit}
      />,
    );
    const textarea = getByPlaceholderText('Leave a comment…');

    rerender(
      <ConsoleCommentComposer
        initiallyOpen
        initialDraft="replacement"
        onSubmit={onSubmit}
      />,
    );

    expect(textarea).toHaveValue('replacement');
  });

  it('reports an empty draft to the parent when the draft is cleared by a new clear revision', () => {
    const onSubmit = jest.fn(submitComment);
    const onDraftChange = jest.fn();
    const { getByPlaceholderText, rerender } = render(
      <ConsoleCommentComposer
        initiallyOpen
        initialDraft="original"
        onSubmit={onSubmit}
        onDraftChange={onDraftChange}
        clearDraftRevision={1}
      />,
    );
    const textarea = getByPlaceholderText('Leave a comment…');

    fireEvent.change(textarea, { target: { value: 'more' } });
    rerender(
      <ConsoleCommentComposer
        initiallyOpen
        initialDraft="original"
        onSubmit={onSubmit}
        onDraftChange={onDraftChange}
        clearDraftRevision={2}
      />,
    );

    expect(textarea).toHaveValue('');
    expect(onDraftChange).toHaveBeenLastCalledWith('');
  });

  it('reports the restored initial draft to the parent on mount', () => {
    const onSubmit = jest.fn(submitComment);
    const onDraftChange = jest.fn();

    render(
      <ConsoleCommentComposer
        initiallyOpen
        initialDraft="restored text"
        onSubmit={onSubmit}
        onDraftChange={onDraftChange}
      />,
    );

    expect(onDraftChange).toHaveBeenCalledWith('restored text');
  });
});
