import { act, fireEvent, render, waitFor } from '@testing-library/react';
import type { ConsoleComment } from '../../logic/types';
import {
  appendAttachmentMarkdown,
  ConsoleCommentComposer,
  insertUploadPlaceholder,
  removePlaceholder,
  replacePlaceholderWithMarkdown,
} from './ConsoleCommentComposer';

const stubSubmit = async (body: string): Promise<ConsoleComment> => ({
  id: 1,
  author: 'HiromiShikata',
  body,
  createdAt: '2026-06-19T11:58:00.000Z',
});

describe('ConsoleCommentComposer', () => {
  it('shows the form when it starts open', () => {
    const { getByPlaceholderText } = render(
      <ConsoleCommentComposer initiallyOpen onSubmit={stubSubmit} />,
    );
    expect(getByPlaceholderText('Leave a comment…')).toBeInTheDocument();
  });

  it('initializes the textarea with initialDraft when provided', () => {
    const { getByPlaceholderText } = render(
      <ConsoleCommentComposer
        initiallyOpen
        initialDraft="Previously typed text"
        onSubmit={stubSubmit}
      />,
    );
    expect(getByPlaceholderText('Leave a comment…')).toHaveValue(
      'Previously typed text',
    );
  });

  it.each([
    ['literal backslash-n', 'draft\\\\ntext'],
    ['literal backslash-n in a link label', '[draft\\\\ntext](url)'],
  ])('%s remains unchanged when restored', (_caseName, initialDraft) => {
    const { getByPlaceholderText } = render(
      <ConsoleCommentComposer
        initiallyOpen
        initialDraft={initialDraft}
        onSubmit={stubSubmit}
      />,
    );

    expect(getByPlaceholderText('Leave a comment…')).toHaveValue(initialDraft);
  });

  it('resynchronizes the mounted textarea with a changed persisted draft before the next keystroke', () => {
    const { getByPlaceholderText, rerender } = render(
      <ConsoleCommentComposer
        initiallyOpen
        initialDraft="draft before upload"
        onSubmit={stubSubmit}
      />,
    );

    rerender(
      <ConsoleCommentComposer
        initiallyOpen
        initialDraft={
          'draft before upload\n![image.png](https://example.test/image)'
        }
        onSubmit={stubSubmit}
      />,
    );
    const textarea = getByPlaceholderText('Leave a comment…');
    expect(textarea).toHaveValue(
      'draft before upload\n![image.png](https://example.test/image)',
    );

    fireEvent.change(textarea, {
      target: {
        value:
          'draft before upload\n![image.png](https://example.test/image) more',
      },
    });
    expect(textarea).toHaveValue(
      'draft before upload\n![image.png](https://example.test/image) more',
    );
  });

  it('calls onDraftChange with every keystroke', () => {
    const onDraftChange = jest.fn();
    const { getByPlaceholderText } = render(
      <ConsoleCommentComposer
        initiallyOpen
        onSubmit={stubSubmit}
        onDraftChange={onDraftChange}
      />,
    );
    fireEvent.change(getByPlaceholderText('Leave a comment…'), {
      target: { value: 'hello' },
    });
    expect(onDraftChange).toHaveBeenCalledWith('hello');
  });

  it('calls onDraftChange with empty string after successful submission', async () => {
    const onDraftChange = jest.fn();
    const { getByPlaceholderText, getByText } = render(
      <ConsoleCommentComposer
        initiallyOpen
        onSubmit={stubSubmit}
        onDraftChange={onDraftChange}
      />,
    );
    fireEvent.change(getByPlaceholderText('Leave a comment…'), {
      target: { value: 'My comment' },
    });
    fireEvent.click(getByText('Comment'));
    await waitFor(() => {
      expect(getByPlaceholderText('Leave a comment…')).toHaveValue('');
    });
    expect(onDraftChange).toHaveBeenCalledWith('');
  });

  it.each([
    {
      name: 'trailing newlines left by an attachment insertion',
      draft:
        'text\n\n\n![name.png](https://github.com/user-attachments/assets/1)\n',
      submittedBody:
        'text\n\n\n![name.png](https://github.com/user-attachments/assets/1)',
    },
    {
      name: 'leading and trailing whitespace',
      draft: '\n  text  \n',
      submittedBody: 'text',
    },
    {
      name: 'trailing newlines, held offline',
      draft: 'text\n\n\n![name.png](held-attachment:h-1)\n',
      submittedBody: 'text\n\n\n![name.png](held-attachment:h-1)',
      held: true,
    },
  ])(
    'clears the draft after a submission when it differs only by surrounding whitespace: $name',
    async ({ draft, submittedBody, held }) => {
      const onSubmit = jest.fn(async (body: string) =>
        held === true ? ('held_offline' as const) : stubSubmit(body),
      );
      const { getByPlaceholderText, getByText } = render(
        <ConsoleCommentComposer initiallyOpen onSubmit={onSubmit} />,
      );
      const textarea = getByPlaceholderText('Leave a comment…');
      fireEvent.change(textarea, { target: { value: draft } });
      fireEvent.click(getByText('Comment'));
      await waitFor(() => {
        expect(textarea).toHaveValue('');
      });
      expect(onSubmit).toHaveBeenCalledTimes(1);
      expect(onSubmit).toHaveBeenCalledWith(submittedBody);
    },
  );

  it('keeps a draft edited with new text while a submission with trailing newlines is pending', async () => {
    let resolveSubmission: (comment: ConsoleComment) => void = () => undefined;
    const onSubmit = jest.fn(
      () =>
        new Promise<ConsoleComment>((resolve) => {
          resolveSubmission = resolve;
        }),
    );
    const { getByPlaceholderText, getByText } = render(
      <ConsoleCommentComposer initiallyOpen onSubmit={onSubmit} />,
    );
    const textarea = getByPlaceholderText('Leave a comment…');
    fireEvent.change(textarea, { target: { value: 'text\n' } });
    fireEvent.click(getByText('Comment'));
    fireEvent.change(textarea, { target: { value: 'text\nmore' } });

    await act(async () => {
      resolveSubmission(await stubSubmit('text'));
    });

    expect(textarea).toHaveValue('text\nmore');
  });

  it('offers the opening control and hides the form when it starts closed', () => {
    const { queryByPlaceholderText, getByText } = render(
      <ConsoleCommentComposer initiallyOpen={false} onSubmit={stubSubmit} />,
    );
    expect(queryByPlaceholderText('Leave a comment…')).toBeNull();
    expect(getByText('💬 Add a comment')).toBeInTheDocument();
  });

  it('opens the form on the control and closes it again so the body regains the height', () => {
    const { getByText, getByPlaceholderText, queryByPlaceholderText } = render(
      <ConsoleCommentComposer initiallyOpen={false} onSubmit={stubSubmit} />,
    );
    fireEvent.click(getByText('💬 Add a comment'));
    expect(getByPlaceholderText('Leave a comment…')).toBeInTheDocument();
    fireEvent.click(getByText('✕ Close'));
    expect(queryByPlaceholderText('Leave a comment…')).toBeNull();
  });

  it('calls onOpenChange with false when the toggle closes an initially open composer', () => {
    const onOpenChange = jest.fn();
    const { getByText } = render(
      <ConsoleCommentComposer
        initiallyOpen
        onSubmit={stubSubmit}
        onOpenChange={onOpenChange}
      />,
    );
    fireEvent.click(getByText('✕ Close'));
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(onOpenChange).toHaveBeenCalledTimes(1);
  });

  it('calls onOpenChange with true when the toggle opens an initially closed composer', () => {
    const onOpenChange = jest.fn();
    const { getByText } = render(
      <ConsoleCommentComposer
        initiallyOpen={false}
        onSubmit={stubSubmit}
        onOpenChange={onOpenChange}
      />,
    );
    fireEvent.click(getByText('💬 Add a comment'));
    expect(onOpenChange).toHaveBeenCalledWith(true);
    expect(onOpenChange).toHaveBeenCalledTimes(1);
  });

  it('does not call onOpenChange on mount', () => {
    const onOpenChange = jest.fn();
    render(
      <ConsoleCommentComposer
        initiallyOpen
        onSubmit={stubSubmit}
        onOpenChange={onOpenChange}
      />,
    );
    expect(onOpenChange).not.toHaveBeenCalled();
  });

  it('does not call onOpenChange for a draft edit that does not toggle the open state', () => {
    const onOpenChange = jest.fn();
    const { getByPlaceholderText } = render(
      <ConsoleCommentComposer
        initiallyOpen
        onSubmit={stubSubmit}
        onOpenChange={onOpenChange}
      />,
    );
    fireEvent.change(getByPlaceholderText('Leave a comment…'), {
      target: { value: 'typing does not open or close the composer' },
    });
    expect(onOpenChange).not.toHaveBeenCalled();
  });

  it('submits the comment, empties the draft and renders no comment of its own', async () => {
    const onSubmit = jest.fn(async (body: string): Promise<ConsoleComment> => ({
      id: 1,
      author: 'HiromiShikata',
      body,
      createdAt: '2026-06-19T11:58:00.000Z',
    }));
    const { container, getByPlaceholderText, getByText, queryByText } = render(
      <ConsoleCommentComposer initiallyOpen onSubmit={onSubmit} />,
    );
    fireEvent.change(getByPlaceholderText('Leave a comment…'), {
      target: { value: 'Looks good after the rebase.' },
    });
    fireEvent.click(getByText('Comment'));
    await waitFor(() => {
      expect(getByPlaceholderText('Leave a comment…')).toHaveValue('');
    });
    expect(onSubmit).toHaveBeenCalledWith('Looks good after the rebase.');
    expect(queryByText('Looks good after the rebase.')).toBeNull();
    expect(container.querySelectorAll('.console-comment').length).toBe(0);
  });

  it('shows a failure message when the submission rejects', async () => {
    const { getByPlaceholderText, getByText, findByRole } = render(
      <ConsoleCommentComposer
        initiallyOpen
        onSubmit={async () => {
          throw new Error('HTTP 500');
        }}
      />,
    );
    fireEvent.change(getByPlaceholderText('Leave a comment…'), {
      target: { value: 'This should fail to post.' },
    });
    fireEvent.click(getByText('Comment'));
    const alert = await findByRole('alert');
    expect(alert.textContent).toContain('HTTP 500');
  });

  it('does not render the attach control when no upload handler is given', () => {
    const { queryByText } = render(
      <ConsoleCommentComposer initiallyOpen onSubmit={stubSubmit} />,
    );
    expect(queryByText('📎 Attach files')).toBeNull();
  });

  it('inserts a placeholder when a file upload starts and replaces it on success', async () => {
    let resolveUpload!: (markdown: string) => void;
    const onUploadFile = jest.fn(
      () =>
        new Promise<string>((resolve) => {
          resolveUpload = resolve;
        }),
    );
    const { getByPlaceholderText, getByLabelText } = render(
      <ConsoleCommentComposer
        initiallyOpen
        onSubmit={stubSubmit}
        onUploadFile={onUploadFile}
      />,
    );
    const textarea = getByPlaceholderText(
      'Leave a comment…',
    ) as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: 'See the screen:' } });
    const file = new File(['binary'], 'shot.png', { type: 'image/png' });
    fireEvent.change(getByLabelText('Attach files'), {
      target: { files: [file] },
    });
    await waitFor(() => {
      expect(textarea.value).toBe(
        'See the screen:\n\n\n\n![uploading shot.png]()\n',
      );
    });
    resolveUpload('![shot](https://github.com/user-attachments/assets/abc)');
    await waitFor(() => {
      expect(textarea.value).toBe(
        'See the screen:\n\n\n\n![shot](https://github.com/user-attachments/assets/abc)\n',
      );
    });
    expect(onUploadFile).toHaveBeenCalledWith(file);
  });

  it('removes the placeholder and the three empty lines when an upload fails', async () => {
    let rejectUpload!: (error: Error) => void;
    const onUploadFile = jest.fn(
      () =>
        new Promise<string>((_, reject) => {
          rejectUpload = reject;
        }),
    );
    const { getByPlaceholderText, getByLabelText, findByRole } = render(
      <ConsoleCommentComposer
        initiallyOpen
        onSubmit={stubSubmit}
        onUploadFile={onUploadFile}
      />,
    );
    const textarea = getByPlaceholderText(
      'Leave a comment…',
    ) as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: 'See the screen:' } });
    const file = new File(['binary'], 'shot.png', { type: 'image/png' });
    fireEvent.change(getByLabelText('Attach files'), {
      target: { files: [file] },
    });
    await waitFor(() => {
      expect(textarea.value).toContain('![uploading shot.png]()');
    });
    rejectUpload(new Error('No GitHub web session is available'));
    await waitFor(() => {
      expect(textarea.value).toBe('See the screen:\n');
    });
    const alert = await findByRole('alert');
    expect(alert.textContent).toContain('No GitHub web session is available');
  });

  it('preserves text typed in the draft while an upload is in flight', async () => {
    let resolveUpload!: (markdown: string) => void;
    const onUploadFile = jest.fn(
      () =>
        new Promise<string>((resolve) => {
          resolveUpload = resolve;
        }),
    );
    const { getByPlaceholderText, getByLabelText } = render(
      <ConsoleCommentComposer
        initiallyOpen
        onSubmit={stubSubmit}
        onUploadFile={onUploadFile}
      />,
    );
    const textarea = getByPlaceholderText(
      'Leave a comment…',
    ) as HTMLTextAreaElement;
    const file = new File(['binary'], 'shot.png', { type: 'image/png' });
    fireEvent.change(getByLabelText('Attach files'), {
      target: { files: [file] },
    });
    await waitFor(() => {
      expect(textarea.value).toContain('![uploading shot.png]()');
    });
    fireEvent.change(textarea, {
      target: {
        value: 'The fix works:\n\n\n\n![uploading shot.png]()\n',
      },
    });
    resolveUpload('![shot](https://github.com/user-attachments/assets/abc)');
    await waitFor(() => {
      expect(textarea.value).toBe(
        'The fix works:\n\n\n\n![shot](https://github.com/user-attachments/assets/abc)\n',
      );
    });
  });

  it('uploads a pasted file and reserves position with a placeholder', async () => {
    const onUploadFile = jest.fn(
      async () => '![pasted](https://github.com/user-attachments/assets/def)',
    );
    const { getByPlaceholderText } = render(
      <ConsoleCommentComposer
        initiallyOpen
        onSubmit={stubSubmit}
        onUploadFile={onUploadFile}
      />,
    );
    const textarea = getByPlaceholderText(
      'Leave a comment…',
    ) as HTMLTextAreaElement;
    const file = new File(['binary'], 'pasted.png', { type: 'image/png' });
    fireEvent.paste(textarea, { clipboardData: { files: [file] } });
    await waitFor(() => {
      expect(textarea.value).toBe(
        '\n\n\n![pasted](https://github.com/user-attachments/assets/def)\n',
      );
    });
    expect(onUploadFile).toHaveBeenCalledWith(file);
  });

  it('uploads a dropped file and reserves position with a placeholder', async () => {
    const onUploadFile = jest.fn(
      async () => '![dropped](https://github.com/user-attachments/assets/ghi)',
    );
    const { getByPlaceholderText } = render(
      <ConsoleCommentComposer
        initiallyOpen
        onSubmit={stubSubmit}
        onUploadFile={onUploadFile}
      />,
    );
    const textarea = getByPlaceholderText(
      'Leave a comment…',
    ) as HTMLTextAreaElement;
    const file = new File(['binary'], 'dropped.png', { type: 'image/png' });
    fireEvent.drop(textarea, { dataTransfer: { files: [file] } });
    await waitFor(() => {
      expect(textarea.value).toBe(
        '\n\n\n![dropped](https://github.com/user-attachments/assets/ghi)\n',
      );
    });
    expect(onUploadFile).toHaveBeenCalledWith(file);
  });

  it('removes the placeholder when text was typed into a reserved empty line and the upload fails', async () => {
    let rejectUpload!: (error: Error) => void;
    const onUploadFile = jest.fn(
      () =>
        new Promise<string>((_, reject) => {
          rejectUpload = reject;
        }),
    );
    const { getByPlaceholderText, getByLabelText } = render(
      <ConsoleCommentComposer
        initiallyOpen
        onSubmit={stubSubmit}
        onUploadFile={onUploadFile}
      />,
    );
    const textarea = getByPlaceholderText(
      'Leave a comment…',
    ) as HTMLTextAreaElement;
    const file = new File(['binary'], 'shot.png', { type: 'image/png' });
    fireEvent.change(getByLabelText('Attach files'), {
      target: { files: [file] },
    });
    await waitFor(() => {
      expect(textarea.value).toContain('![uploading shot.png]()');
    });
    fireEvent.change(textarea, {
      target: { value: '\n見てください\n\n![uploading shot.png]()\n' },
    });
    rejectUpload(new Error('network error'));
    await waitFor(() => {
      expect(textarea.value).not.toContain('![uploading shot.png]()');
    });
  });

  it('renders only the Comment button when neither onOkAndAwaitingWorkspace nor onSubmitAndMoveToAwaitingWorkspace is provided', () => {
    const { queryByText, getByText } = render(
      <ConsoleCommentComposer initiallyOpen onSubmit={stubSubmit} />,
    );
    expect(getByText('Comment')).toBeInTheDocument();
    expect(queryByText('ok & Awaiting Workspace')).toBeNull();
    expect(queryByText('Comment & Awaiting Workspace')).toBeNull();
  });

  it('renders ok & Awaiting Workspace between Comment and Comment & Awaiting Workspace when both callbacks are provided', () => {
    const { getAllByRole } = render(
      <ConsoleCommentComposer
        initiallyOpen
        onSubmit={stubSubmit}
        onOkAndAwaitingWorkspace={() => {}}
        onSubmitAndMoveToAwaitingWorkspace={stubSubmit}
      />,
    );
    const buttons = getAllByRole('button').filter((b) =>
      [
        'Comment',
        'ok & Awaiting Workspace',
        'Comment & Awaiting Workspace',
      ].includes(b.textContent ?? ''),
    );
    expect(buttons.map((b) => b.textContent)).toEqual([
      'Comment',
      'ok & Awaiting Workspace',
      'Comment & Awaiting Workspace',
    ]);
  });

  it('calls onOkAndAwaitingWorkspace when the ok & Awaiting Workspace button is clicked', () => {
    const onOkAndAwaitingWorkspace = jest.fn();
    const { getByText } = render(
      <ConsoleCommentComposer
        initiallyOpen
        onSubmit={stubSubmit}
        onOkAndAwaitingWorkspace={onOkAndAwaitingWorkspace}
      />,
    );
    fireEvent.click(getByText('ok & Awaiting Workspace'));
    expect(onOkAndAwaitingWorkspace).toHaveBeenCalledTimes(1);
  });

  it('disables the ok & Awaiting Workspace button while a comment is being posted', async () => {
    let resolvePost!: () => void;
    const slowSubmit = async (_body: string): Promise<ConsoleComment> =>
      new Promise((resolve) => {
        resolvePost = () =>
          resolve({
            id: 1,
            author: 'HiromiShikata',
            body: _body,
            createdAt: '2026-06-19T11:58:00.000Z',
          });
      });
    const { getByPlaceholderText, getByText } = render(
      <ConsoleCommentComposer
        initiallyOpen
        onSubmit={slowSubmit}
        onOkAndAwaitingWorkspace={() => {}}
        onSubmitAndMoveToAwaitingWorkspace={stubSubmit}
      />,
    );
    fireEvent.change(getByPlaceholderText('Leave a comment…'), {
      target: { value: 'in-flight comment' },
    });
    fireEvent.click(getByText('Comment'));
    await waitFor(() => {
      expect(getByText('ok & Awaiting Workspace')).toBeDisabled();
    });
    await act(async () => {
      resolvePost();
    });
  });

  it('does not render ok & Awaiting Workspace when onOkAndAwaitingWorkspace is not provided', () => {
    const { queryByText } = render(
      <ConsoleCommentComposer
        initiallyOpen
        onSubmit={stubSubmit}
        onSubmitAndMoveToAwaitingWorkspace={stubSubmit}
      />,
    );
    expect(queryByText('ok & Awaiting Workspace')).toBeNull();
  });

  it('renders both Comment and Comment & Awaiting Workspace buttons when onSubmitAndMoveToAwaitingWorkspace is provided', () => {
    const { getByText } = render(
      <ConsoleCommentComposer
        initiallyOpen
        onSubmit={stubSubmit}
        onSubmitAndMoveToAwaitingWorkspace={stubSubmit}
      />,
    );
    expect(getByText('Comment')).toBeInTheDocument();
    expect(getByText('Comment & Awaiting Workspace')).toBeInTheDocument();
  });

  it('calls onSubmit and clears draft when the left Comment button is clicked', async () => {
    const onSubmit = jest.fn(stubSubmit);
    const onSubmitAndMoveToAwaitingWorkspace = jest.fn(stubSubmit);
    const { getByPlaceholderText, getByText } = render(
      <ConsoleCommentComposer
        initiallyOpen
        onSubmit={onSubmit}
        onSubmitAndMoveToAwaitingWorkspace={onSubmitAndMoveToAwaitingWorkspace}
      />,
    );
    fireEvent.change(getByPlaceholderText('Leave a comment…'), {
      target: { value: 'Left button comment.' },
    });
    fireEvent.click(getByText('Comment'));
    await waitFor(() => {
      expect(getByPlaceholderText('Leave a comment…')).toHaveValue('');
    });
    expect(onSubmit).toHaveBeenCalledWith('Left button comment.');
    expect(onSubmitAndMoveToAwaitingWorkspace).not.toHaveBeenCalled();
  });

  it('calls onSubmitAndMoveToAwaitingWorkspace and clears draft when the right button is clicked', async () => {
    const onSubmit = jest.fn(stubSubmit);
    const onSubmitAndMoveToAwaitingWorkspace = jest.fn(stubSubmit);
    const { getByPlaceholderText, getByText } = render(
      <ConsoleCommentComposer
        initiallyOpen
        onSubmit={onSubmit}
        onSubmitAndMoveToAwaitingWorkspace={onSubmitAndMoveToAwaitingWorkspace}
      />,
    );
    fireEvent.change(getByPlaceholderText('Leave a comment…'), {
      target: { value: 'Right button comment.' },
    });
    fireEvent.click(getByText('Comment & Awaiting Workspace'));
    await waitFor(() => {
      expect(getByPlaceholderText('Leave a comment…')).toHaveValue('');
    });
    expect(onSubmitAndMoveToAwaitingWorkspace).toHaveBeenCalledWith(
      'Right button comment.',
    );
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('shows an error message when the right button click results in an error', async () => {
    const { getByPlaceholderText, getByText, findByRole } = render(
      <ConsoleCommentComposer
        initiallyOpen
        onSubmit={stubSubmit}
        onSubmitAndMoveToAwaitingWorkspace={async () => {
          throw new Error('move failed');
        }}
      />,
    );
    fireEvent.change(getByPlaceholderText('Leave a comment…'), {
      target: { value: 'Will fail to move.' },
    });
    fireEvent.click(getByText('Comment & Awaiting Workspace'));
    const alert = await findByRole('alert');
    expect(alert.textContent).toContain('move failed');
  });

  it('shows the upload failure reason when the upload rejects', async () => {
    const { getByLabelText, findByRole } = render(
      <ConsoleCommentComposer
        initiallyOpen
        onSubmit={stubSubmit}
        onUploadFile={async () => {
          throw new Error('No GitHub web session is available');
        }}
      />,
    );
    fireEvent.change(getByLabelText('Attach files'), {
      target: { files: [new File(['x'], 'shot.png', { type: 'image/png' })] },
    });
    const alert = await findByRole('alert');
    expect(alert.textContent).toContain('No GitHub web session is available');
  });

  it('preserves the cursor position in the textarea when a file upload replaces the placeholder', async () => {
    let resolveUpload!: (markdown: string) => void;
    const onUploadFile = jest.fn(
      () =>
        new Promise<string>((resolve) => {
          resolveUpload = resolve;
        }),
    );
    const { getByPlaceholderText, getByLabelText } = render(
      <ConsoleCommentComposer
        initiallyOpen
        onSubmit={stubSubmit}
        onUploadFile={onUploadFile}
      />,
    );
    const textarea = getByPlaceholderText(
      'Leave a comment…',
    ) as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: 'Hello world' } });
    textarea.setSelectionRange(5, 5);
    const file = new File(['binary'], 'shot.png', { type: 'image/png' });
    fireEvent.change(getByLabelText('Attach files'), {
      target: { files: [file] },
    });
    await waitFor(() => {
      expect(textarea.value).toContain('![uploading shot.png]()');
    });
    expect(textarea.selectionStart).toBe(5);
    expect(textarea.selectionEnd).toBe(5);
    resolveUpload('![shot](https://github.com/user-attachments/assets/abc)');
    await waitFor(() => {
      expect(textarea.value).not.toContain('![uploading shot.png]()');
    });
    expect(textarea.selectionStart).toBe(5);
    expect(textarea.selectionEnd).toBe(5);
  });

  it('preserves the cursor position in the textarea when a file upload fails and the placeholder is removed', async () => {
    let rejectUpload!: (error: Error) => void;
    const onUploadFile = jest.fn(
      () =>
        new Promise<string>((_, reject) => {
          rejectUpload = reject;
        }),
    );
    const { getByPlaceholderText, getByLabelText } = render(
      <ConsoleCommentComposer
        initiallyOpen
        onSubmit={stubSubmit}
        onUploadFile={onUploadFile}
      />,
    );
    const textarea = getByPlaceholderText(
      'Leave a comment…',
    ) as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: 'Hello world' } });
    textarea.setSelectionRange(5, 5);
    const file = new File(['binary'], 'shot.png', { type: 'image/png' });
    fireEvent.change(getByLabelText('Attach files'), {
      target: { files: [file] },
    });
    await waitFor(() => {
      expect(textarea.value).toContain('![uploading shot.png]()');
    });
    expect(textarea.selectionStart).toBe(5);
    expect(textarea.selectionEnd).toBe(5);
    rejectUpload(new Error('network error'));
    await waitFor(() => {
      expect(textarea.value).not.toContain('![uploading shot.png]()');
    });
    expect(textarea.selectionStart).toBe(5);
    expect(textarea.selectionEnd).toBe(5);
  });

  it('disables the Comment button when the draft is empty', () => {
    const { getByText } = render(
      <ConsoleCommentComposer initiallyOpen onSubmit={stubSubmit} />,
    );
    expect(getByText('Comment')).toBeDisabled();
  });

  it('enables the Comment button when the draft has content', () => {
    const { getByText, getByPlaceholderText } = render(
      <ConsoleCommentComposer initiallyOpen onSubmit={stubSubmit} />,
    );
    fireEvent.change(getByPlaceholderText('Leave a comment…'), {
      target: { value: 'some text' },
    });
    expect(getByText('Comment')).not.toBeDisabled();
  });

  it('disables the Comment button when the draft contains only whitespace', () => {
    const { getByText, getByPlaceholderText } = render(
      <ConsoleCommentComposer initiallyOpen onSubmit={stubSubmit} />,
    );
    fireEvent.change(getByPlaceholderText('Leave a comment…'), {
      target: { value: '   ' },
    });
    expect(getByText('Comment')).toBeDisabled();
  });

  it('disables the Comment & Awaiting Workspace button when the draft is empty', () => {
    const { getByText } = render(
      <ConsoleCommentComposer
        initiallyOpen
        onSubmit={stubSubmit}
        onSubmitAndMoveToAwaitingWorkspace={stubSubmit}
      />,
    );
    expect(getByText('Comment & Awaiting Workspace')).toBeDisabled();
  });

  it('enables the Comment & Awaiting Workspace button when the draft has content', () => {
    const { getByText, getByPlaceholderText } = render(
      <ConsoleCommentComposer
        initiallyOpen
        onSubmit={stubSubmit}
        onSubmitAndMoveToAwaitingWorkspace={stubSubmit}
      />,
    );
    fireEvent.change(getByPlaceholderText('Leave a comment…'), {
      target: { value: 'some text' },
    });
    expect(getByText('Comment & Awaiting Workspace')).not.toBeDisabled();
  });

  it('disables the Comment & Awaiting Workspace button when the draft contains only whitespace', () => {
    const { getByText, getByPlaceholderText } = render(
      <ConsoleCommentComposer
        initiallyOpen
        onSubmit={stubSubmit}
        onSubmitAndMoveToAwaitingWorkspace={stubSubmit}
      />,
    );
    fireEvent.change(getByPlaceholderText('Leave a comment…'), {
      target: { value: '   ' },
    });
    expect(getByText('Comment & Awaiting Workspace')).toBeDisabled();
  });

  it('does not disable the ok & Awaiting Workspace button when the draft is empty', () => {
    const { getByText } = render(
      <ConsoleCommentComposer
        initiallyOpen
        onSubmit={stubSubmit}
        onOkAndAwaitingWorkspace={() => {}}
      />,
    );
    expect(getByText('ok & Awaiting Workspace')).not.toBeDisabled();
  });

  it('re-disables the Comment button after the draft is cleared back to empty', () => {
    const { getByText, getByPlaceholderText } = render(
      <ConsoleCommentComposer initiallyOpen onSubmit={stubSubmit} />,
    );
    const textarea = getByPlaceholderText('Leave a comment…');
    fireEvent.change(textarea, { target: { value: 'some text' } });
    expect(getByText('Comment')).not.toBeDisabled();
    fireEvent.change(textarea, { target: { value: '' } });
    expect(getByText('Comment')).toBeDisabled();
  });

  it('re-disables the Comment & Awaiting Workspace button after the draft is cleared back to empty', () => {
    const { getByText, getByPlaceholderText } = render(
      <ConsoleCommentComposer
        initiallyOpen
        onSubmit={stubSubmit}
        onSubmitAndMoveToAwaitingWorkspace={stubSubmit}
      />,
    );
    const textarea = getByPlaceholderText('Leave a comment…');
    fireEvent.change(textarea, { target: { value: 'some text' } });
    expect(getByText('Comment & Awaiting Workspace')).not.toBeDisabled();
    fireEvent.change(textarea, { target: { value: '' } });
    expect(getByText('Comment & Awaiting Workspace')).toBeDisabled();
  });

  it('keeps the Comment button enabled while a file upload is in flight and posts the placeholder body without waiting', async () => {
    let resolveUpload!: (markdown: string) => void;
    const onUploadFile = jest.fn(
      () =>
        new Promise<string>((resolve) => {
          resolveUpload = resolve;
        }),
    );
    const onSubmit = jest.fn(async (body: string): Promise<ConsoleComment> => ({
      id: 2,
      author: 'HiromiShikata',
      body,
      createdAt: '2026-06-19T11:58:00.000Z',
    }));
    const { getByPlaceholderText, getByLabelText, getByText } = render(
      <ConsoleCommentComposer
        initiallyOpen
        onSubmit={onSubmit}
        onUploadFile={onUploadFile}
      />,
    );
    const textarea = getByPlaceholderText(
      'Leave a comment…',
    ) as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: 'some text' } });
    const file = new File(['binary'], 'shot.png', { type: 'image/png' });
    fireEvent.change(getByLabelText('Attach files'), {
      target: { files: [file] },
    });
    await waitFor(() => {
      expect(textarea.value).toContain('![uploading shot.png]()');
    });
    expect(getByText('Comment')).toBeEnabled();
    fireEvent.click(getByText('Comment'));
    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalledTimes(1);
    });
    expect(onSubmit.mock.calls[0][0]).toContain('![uploading shot.png]()');
    resolveUpload('![shot](https://github.com/user-attachments/assets/abc)');
  });

  it('keeps the Comment & Awaiting Workspace button enabled while a file upload is in flight and hands the placeholder body over at once', async () => {
    let resolveUpload!: (markdown: string) => void;
    const onUploadFile = jest.fn(
      () =>
        new Promise<string>((resolve) => {
          resolveUpload = resolve;
        }),
    );
    const onSubmitAndMoveToAwaitingWorkspace = jest.fn(
      async (body: string): Promise<ConsoleComment> => ({
        id: 3,
        author: 'HiromiShikata',
        body,
        createdAt: '2026-06-19T11:58:00.000Z',
      }),
    );
    const { getByPlaceholderText, getByLabelText, getByText } = render(
      <ConsoleCommentComposer
        initiallyOpen
        onSubmit={stubSubmit}
        onUploadFile={onUploadFile}
        onSubmitAndMoveToAwaitingWorkspace={onSubmitAndMoveToAwaitingWorkspace}
      />,
    );
    const textarea = getByPlaceholderText(
      'Leave a comment…',
    ) as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: 'some text' } });
    const file = new File(['binary'], 'shot.png', { type: 'image/png' });
    fireEvent.change(getByLabelText('Attach files'), {
      target: { files: [file] },
    });
    await waitFor(() => {
      expect(textarea.value).toContain('![uploading shot.png]()');
    });
    expect(getByText('Comment & Awaiting Workspace')).toBeEnabled();
    fireEvent.click(getByText('Comment & Awaiting Workspace'));
    await waitFor(() => {
      expect(onSubmitAndMoveToAwaitingWorkspace).toHaveBeenCalledTimes(1);
    });
    expect(onSubmitAndMoveToAwaitingWorkspace.mock.calls[0][0]).toContain(
      '![uploading shot.png]()',
    );
    resolveUpload('![shot](https://github.com/user-attachments/assets/abc)');
  });

  it('keeps both Comment and Comment & Awaiting Workspace enabled across the in-flight upload and after it resolves', async () => {
    let resolveUpload!: (markdown: string) => void;
    const onUploadFile = jest.fn(
      () =>
        new Promise<string>((resolve) => {
          resolveUpload = resolve;
        }),
    );
    const { getByPlaceholderText, getByLabelText, getByText } = render(
      <ConsoleCommentComposer
        initiallyOpen
        onSubmit={stubSubmit}
        onUploadFile={onUploadFile}
        onSubmitAndMoveToAwaitingWorkspace={stubSubmit}
      />,
    );
    const textarea = getByPlaceholderText(
      'Leave a comment…',
    ) as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: 'some text' } });
    const file = new File(['binary'], 'shot.png', { type: 'image/png' });
    fireEvent.change(getByLabelText('Attach files'), {
      target: { files: [file] },
    });
    await waitFor(() => {
      expect(textarea.value).toContain('![uploading shot.png]()');
    });
    expect(getByText('Comment')).toBeEnabled();
    expect(getByText('Comment & Awaiting Workspace')).toBeEnabled();
    resolveUpload('![shot](https://github.com/user-attachments/assets/abc)');
    await waitFor(() => {
      expect(textarea.value).not.toContain('![uploading shot.png]()');
    });
    expect(getByText('Comment')).toBeEnabled();
    expect(getByText('Comment & Awaiting Workspace')).toBeEnabled();
  });

  it('does not disable the ok & Awaiting Workspace button while a file upload is in flight', async () => {
    let resolveUpload!: (markdown: string) => void;
    const onUploadFile = jest.fn(
      () =>
        new Promise<string>((resolve) => {
          resolveUpload = resolve;
        }),
    );
    const { getByPlaceholderText, getByLabelText, getByText } = render(
      <ConsoleCommentComposer
        initiallyOpen
        onSubmit={stubSubmit}
        onUploadFile={onUploadFile}
        onOkAndAwaitingWorkspace={() => {}}
      />,
    );
    const textarea = getByPlaceholderText(
      'Leave a comment…',
    ) as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: 'some text' } });
    const file = new File(['binary'], 'shot.png', { type: 'image/png' });
    fireEvent.change(getByLabelText('Attach files'), {
      target: { files: [file] },
    });
    await waitFor(() => {
      expect(textarea.value).toContain('![uploading shot.png]()');
    });
    expect(getByText('ok & Awaiting Workspace')).not.toBeDisabled();
    resolveUpload('![shot](https://github.com/user-attachments/assets/abc)');
    await waitFor(() => {
      expect(textarea.value).not.toContain('![uploading shot.png]()');
    });
  });

  it('does not disable the ok & Awaiting Workspace button when the draft has content', () => {
    const { getByText, getByPlaceholderText } = render(
      <ConsoleCommentComposer
        initiallyOpen
        onSubmit={stubSubmit}
        onOkAndAwaitingWorkspace={() => {}}
      />,
    );
    fireEvent.change(getByPlaceholderText('Leave a comment…'), {
      target: { value: 'some text' },
    });
    expect(getByText('ok & Awaiting Workspace')).not.toBeDisabled();
  });

  it('continues an unordered list item with a new marker line when Enter is pressed at the end of a list line', () => {
    const { getByPlaceholderText } = render(
      <ConsoleCommentComposer initiallyOpen onSubmit={stubSubmit} />,
    );
    const textarea = getByPlaceholderText(
      'Leave a comment…',
    ) as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: '- first item' } });
    textarea.setSelectionRange(textarea.value.length, textarea.value.length);
    fireEvent.keyDown(textarea, { key: 'Enter' });
    expect(textarea.value).toBe('- first item\n- ');
    expect(textarea.selectionStart).toBe('- first item\n- '.length);
    expect(textarea.selectionEnd).toBe('- first item\n- '.length);
  });

  it('exits the list by clearing the marker when Enter is pressed on an empty list item line', () => {
    const { getByPlaceholderText } = render(
      <ConsoleCommentComposer initiallyOpen onSubmit={stubSubmit} />,
    );
    const textarea = getByPlaceholderText(
      'Leave a comment…',
    ) as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: '- ' } });
    textarea.setSelectionRange(2, 2);
    fireEvent.keyDown(textarea, { key: 'Enter' });
    expect(textarea.value).toBe('');
    expect(textarea.selectionStart).toBe(0);
    expect(textarea.selectionEnd).toBe(0);
  });

  it('leaves the textarea completely unchanged when Enter fires during IME composition', () => {
    const { getByPlaceholderText } = render(
      <ConsoleCommentComposer initiallyOpen onSubmit={stubSubmit} />,
    );
    const textarea = getByPlaceholderText(
      'Leave a comment…',
    ) as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: '- ' } });
    textarea.setSelectionRange(2, 2);
    fireEvent.keyDown(textarea, { key: 'Enter', isComposing: true });
    expect(textarea.value).toBe('- ');
    expect(textarea.selectionStart).toBe(2);
    expect(textarea.selectionEnd).toBe(2);
  });
});

describe('insertUploadPlaceholder', () => {
  it('writes the placeholder with three empty lines when the draft is empty', () => {
    expect(insertUploadPlaceholder('', 'shot.png')).toBe(
      '\n\n\n![uploading shot.png]()\n',
    );
  });

  it('normalizes the draft to end with one newline then adds three empty lines before the placeholder', () => {
    expect(insertUploadPlaceholder('See the screen:', 'shot.png')).toBe(
      'See the screen:\n\n\n\n![uploading shot.png]()\n',
    );
  });

  it('does not double the trailing newline when the draft already ends with one', () => {
    expect(insertUploadPlaceholder('See the screen:\n', 'shot.png')).toBe(
      'See the screen:\n\n\n\n![uploading shot.png]()\n',
    );
  });

  it('strips multiple trailing newlines before normalizing', () => {
    expect(insertUploadPlaceholder('See the screen:\n\n', 'shot.png')).toBe(
      'See the screen:\n\n\n\n![uploading shot.png]()\n',
    );
  });
});

describe('replacePlaceholderWithMarkdown', () => {
  it('replaces the placeholder line with the returned markdown', () => {
    const draft = 'See the screen:\n\n\n\n![uploading shot.png]()\n';
    expect(
      replacePlaceholderWithMarkdown(
        draft,
        'shot.png',
        '![shot](https://github.com/user-attachments/assets/abc)',
      ),
    ).toBe(
      'See the screen:\n\n\n\n![shot](https://github.com/user-attachments/assets/abc)\n',
    );
  });

  it('replaces only the first occurrence when two uploads share the same file name', () => {
    const draft =
      'text\n\n\n\n![uploading file.png]()\n\n\n\n![uploading file.png]()\n';
    expect(
      replacePlaceholderWithMarkdown(draft, 'file.png', '![img](url)'),
    ).toBe('text\n\n\n\n![img](url)\n\n\n\n![uploading file.png]()\n');
  });

  it('falls back to appending when the placeholder is absent', () => {
    expect(
      replacePlaceholderWithMarkdown('text\n', 'shot.png', '![shot](url)'),
    ).toBe('text\n![shot](url)\n');
  });
});

describe('removePlaceholder', () => {
  it('removes the placeholder and the three empty lines added with it', () => {
    const draft = 'See the screen:\n\n\n\n![uploading shot.png]()\n';
    expect(removePlaceholder(draft, 'shot.png')).toBe('See the screen:\n');
  });

  it('leaves the draft empty when the placeholder was inserted into an empty draft', () => {
    const draft = '\n\n\n![uploading shot.png]()\n';
    expect(removePlaceholder(draft, 'shot.png')).toBe('');
  });

  it('returns the draft unchanged when the placeholder is absent', () => {
    expect(removePlaceholder('text\n', 'shot.png')).toBe('text\n');
  });

  it('removes the placeholder when text was typed into the second reserved empty line', () => {
    const draft = '\n見てください\n\n![uploading shot.png]()\n';
    expect(removePlaceholder(draft, 'shot.png')).not.toContain(
      '![uploading shot.png]()',
    );
  });

  it('removes the placeholder when text was typed into the third reserved empty line', () => {
    const draft = '\n\n見てください\n![uploading shot.png]()\n';
    expect(removePlaceholder(draft, 'shot.png')).not.toContain(
      '![uploading shot.png]()',
    );
  });
});

describe('appendAttachmentMarkdown', () => {
  it('returns the markdown alone when the draft is empty', () => {
    expect(appendAttachmentMarkdown('', '![a](b)')).toBe('![a](b)\n');
  });

  it('adds a separating newline when the draft does not end with one', () => {
    expect(appendAttachmentMarkdown('hello', '![a](b)')).toBe(
      'hello\n![a](b)\n',
    );
  });

  it('does not add a second newline when the draft already ends with one', () => {
    expect(appendAttachmentMarkdown('hello\n', '![a](b)')).toBe(
      'hello\n![a](b)\n',
    );
  });

  it('keeps Comment enabled and submits the placeholder body while an upload is in flight', async () => {
    const onSubmit = jest.fn(stubSubmit);
    const onUploadFile = jest.fn(() => new Promise<string>(() => undefined));
    const { getByPlaceholderText, getByLabelText, getByRole } = render(
      <ConsoleCommentComposer
        initiallyOpen
        onSubmit={onSubmit}
        onUploadFile={onUploadFile}
      />,
    );
    const textarea = getByPlaceholderText(
      'Leave a comment…',
    ) as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: 'The fix works:' } });
    const file = new File(['binary'], 'shot.png', { type: 'image/png' });
    fireEvent.change(getByLabelText('Attach files'), {
      target: { files: [file] },
    });
    await waitFor(() => {
      expect(textarea.value).toContain('![uploading shot.png]()');
    });
    const commentButton = getByRole('button', { name: 'Comment' });
    expect(commentButton).toBeEnabled();
    fireEvent.click(commentButton);
    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalledTimes(1);
    });
    expect(onSubmit.mock.calls[0][0]).toContain('![uploading shot.png]()');
  });

  it('clears the composer when a comment waiting on an upload is handed over, and does not re-post its text after the upload lands', async () => {
    let resolveUpload!: (markdown: string) => void;
    const onUploadFile = jest.fn(
      () =>
        new Promise<string>((resolve) => {
          resolveUpload = resolve;
        }),
    );
    const onSubmit = jest.fn(stubSubmit);
    const { getByPlaceholderText, getByLabelText, getByRole } = render(
      <ConsoleCommentComposer
        initiallyOpen
        onSubmit={onSubmit}
        onUploadFile={onUploadFile}
      />,
    );
    const textarea = getByPlaceholderText(
      'Leave a comment…',
    ) as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: 'The fix works:' } });
    fireEvent.change(getByLabelText('Attach files'), {
      target: {
        files: [new File(['binary'], 'shot.png', { type: 'image/png' })],
      },
    });
    await waitFor(() => {
      expect(textarea.value).toContain('![uploading shot.png]()');
    });
    fireEvent.click(getByRole('button', { name: 'Comment' }));
    await waitFor(() => {
      expect(textarea.value).toBe('');
    });
    resolveUpload('![shot](https://github.com/user-attachments/assets/abc)');
    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalledTimes(1);
    });
    expect(textarea.value).toBe('');
    expect(onSubmit.mock.calls[0][0]).toContain('![uploading shot.png]()');
  });

  it('restores the typed text and shows the failure when a comment waiting on an upload fails to post', async () => {
    let resolveUpload!: (markdown: string) => void;
    const onUploadFile = jest.fn(
      () =>
        new Promise<string>((resolve) => {
          resolveUpload = resolve;
        }),
    );
    const onSubmit = jest.fn(async (): Promise<ConsoleComment> => {
      throw new Error(
        'Image upload failed for shot.png; the comment was not posted.',
      );
    });
    const { getByPlaceholderText, getByLabelText, getByRole, findByText } =
      render(
        <ConsoleCommentComposer
          initiallyOpen
          onSubmit={onSubmit}
          onUploadFile={onUploadFile}
        />,
      );
    const textarea = getByPlaceholderText(
      'Leave a comment…',
    ) as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: 'The fix works:' } });
    fireEvent.change(getByLabelText('Attach files'), {
      target: {
        files: [new File(['binary'], 'shot.png', { type: 'image/png' })],
      },
    });
    await waitFor(() => {
      expect(textarea.value).toContain('![uploading shot.png]()');
    });
    fireEvent.click(getByRole('button', { name: 'Comment' }));
    await findByText(/Failed: Image upload failed for shot.png/);
    expect(textarea.value).toContain('The fix works:');
    expect(textarea.value).toContain('![uploading shot.png]()');
    resolveUpload('![shot](https://github.com/user-attachments/assets/abc)');
  });

  it('keeps the in-flight upload and the second same-name upload, and links both', async () => {
    let resolveFirst!: (markdown: string) => void;
    let resolveSecond!: (markdown: string) => void;
    const onUploadFile = jest
      .fn<Promise<string>, [File | File[]]>()
      .mockImplementationOnce(
        () =>
          new Promise<string>((resolve) => {
            resolveFirst = resolve;
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise<string>((resolve) => {
            resolveSecond = resolve;
          }),
      );
    const { getByPlaceholderText, getByLabelText } = render(
      <ConsoleCommentComposer
        initiallyOpen
        onSubmit={stubSubmit}
        onUploadFile={onUploadFile}
      />,
    );
    const textarea = getByPlaceholderText(
      'Leave a comment…',
    ) as HTMLTextAreaElement;
    const attach = (): void => {
      fireEvent.change(getByLabelText('Attach files'), {
        target: {
          files: [new File(['binary'], 'shot.png', { type: 'image/png' })],
        },
      });
    };
    attach();
    await waitFor(() => {
      expect(textarea.value).toContain('![uploading shot.png]()');
    });
    attach();
    await waitFor(() => {
      expect(onUploadFile).toHaveBeenCalledTimes(2);
    });
    expect(textarea.value).toContain('![uploading shot.png]()');
    expect(textarea.value).toContain('![uploading shot.png%20(2)]()');
    resolveFirst('![shot](https://github.com/user-attachments/assets/abc)');
    resolveSecond('![shot](https://github.com/user-attachments/assets/def)');
    await waitFor(() => {
      expect(textarea.value).toContain(
        '![shot](https://github.com/user-attachments/assets/abc)',
      );
      expect(textarea.value).toContain(
        '![shot](https://github.com/user-attachments/assets/def)',
      );
    });
    expect(textarea.value).not.toContain('uploading');
  });
});
