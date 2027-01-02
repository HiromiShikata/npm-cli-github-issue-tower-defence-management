import { fireEvent, render, waitFor } from '@testing-library/react';
import {
  assertNoUnfinishedUploadPlaceholder,
  claimPendingUploads,
  registerPendingUploadBatch,
  uploadingPlaceholderFor,
} from '../../lib/pendingUploads';
import type { ConsoleComment } from '../../logic/types';
import {
  ConsoleCommentComposer,
  insertUploadPlaceholder,
  replacePlaceholderWithMarkdown,
} from './ConsoleCommentComposer';

const submitComment = async (body: string): Promise<ConsoleComment> => ({
  id: 1,
  author: 'HiromiShikata',
  body,
  createdAt: '2026-12-19T00:00:00.000Z',
});

describe('ConsoleCommentComposer same-name concurrent upload failure', () => {
  it('numbers the second same-name placeholder with a literal space', () => {
    expect(insertUploadPlaceholder('', 'same.png')).toBe(
      '![uploading same.png]()\n',
    );
    expect(
      insertUploadPlaceholder('![uploading same.png]()\n', 'same.png', 2),
    ).toBe('![uploading same.png]()\n\n\n![uploading same.png (2)]()\n');
  });

  it('keeps typed text when sending is refused', async () => {
    const onSubmit = jest.fn(
      async (): Promise<ConsoleComment> => {
        throw new Error('sending refused');
      },
    );
    const { getByPlaceholderText, getByRole, findByRole } = render(
      <ConsoleCommentComposer
        initiallyOpen
        onSubmit={onSubmit}
      />,
    );
    const textarea = getByPlaceholderText('Leave a comment…');
    fireEvent.change(textarea, { target: { value: 'Keep this typed text' } });
    fireEvent.click(getByRole('button', { name: 'Comment' }));

    await expect(findByRole('alert')).resolves.toHaveTextContent(
      'sending refused',
    );
    expect(textarea).toHaveValue('Keep this typed text');
  });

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
      const draftValue = (
        getByPlaceholderText('Leave a comment…') as HTMLTextAreaElement
      ).value;
      expect(draftValue).toContain('![first](https://example.test/first)');
      expect(draftValue).not.toContain('uploading');
    });
  });

  it.each(['a]().png', 'Screen Shot.png'])(
    'uses the gate-compatible placeholder for %s and does not block send after completion',
    async (fileName) => {
      const draft = insertUploadPlaceholder('', fileName);
      const placeholder = uploadingPlaceholderFor(fileName);
      expect(draft).toContain(placeholder);

      registerPendingUploadBatch(
        `placeholder-${fileName}`,
        [fileName],
        Promise.resolve(
          JSON.stringify([
            {
              status: 'uploaded',
              markdown: '![uploaded](https://example.test/uploaded)',
            },
          ]),
        ),
      );
      const claim = claimPendingUploads(`placeholder-${fileName}`, draft);
      const markdown = await claim.resolve();
      const completedDraft = replacePlaceholderWithMarkdown(
        draft,
        fileName,
        markdown,
      );

      expect(completedDraft).not.toContain(placeholder);
      expect(() =>
        assertNoUnfinishedUploadPlaceholder(completedDraft),
      ).not.toThrow();
    },
  );
});
