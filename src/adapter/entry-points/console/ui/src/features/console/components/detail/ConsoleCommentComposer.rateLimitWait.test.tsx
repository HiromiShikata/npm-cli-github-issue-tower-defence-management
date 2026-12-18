import { act, fireEvent, render } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { failedSubmitAutoRetryDelayMs } from '../../logic/failedSubmitAutoRetry';
import type { ConsoleComment } from '../../logic/types';
import { ConsoleCommentComposer } from './ConsoleCommentComposer';

const submitComment = async (body: string): Promise<ConsoleComment> => ({
  id: 1,
  author: 'HiromiShikata',
  body,
  createdAt: '2026-06-19T11:58:00.000Z',
});

describe('ConsoleCommentComposer rate-limited upload', () => {
  it('waits until the retry time before retrying a rate-limited upload', async () => {
    jest.useFakeTimers();
    const nowEpochMs = Date.UTC(2026, 11, 13, 16, 39, 0);
    const retryNotBeforeEpochMs = Date.UTC(2026, 11, 13, 16, 40, 0);
    jest.setSystemTime(nowEpochMs);
    const file = new File(['image'], 'waiting.png', { type: 'image/png' });
    const onUploadFile = jest
      .fn<Promise<string>, [File | File[]]>()
      .mockResolvedValueOnce(
        JSON.stringify([
          {
            fileName: file.name,
            status: 'failed',
            error: 'rate limited',
            rateLimited: true,
            retryNotBeforeEpochMs,
          },
        ]),
      )
      .mockResolvedValueOnce(
        JSON.stringify([
          {
            fileName: file.name,
            status: 'uploaded',
            markdown: '![waiting.png](https://example.test/waiting)',
          },
        ]),
      );
    const view = render(
      <ConsoleCommentComposer
        initiallyOpen
        onSubmit={submitComment}
        onUploadFile={onUploadFile}
      />,
    );

    fireEvent.change(view.getByLabelText('Attach files'), {
      target: { files: [file] },
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(view.queryByRole('alert')).toBeNull();
    expect(view.queryByText(/^Upload failed/)).toBeNull();
    expect(view.getByText(/16:40/)).toBeTruthy();
    expect(onUploadFile).toHaveBeenCalledTimes(1);

    await act(async () => {
      await jest.advanceTimersByTimeAsync(
        retryNotBeforeEpochMs - nowEpochMs - 1,
      );
    });
    expect(onUploadFile).toHaveBeenCalledTimes(1);
    await act(async () => {
      await jest.advanceTimersByTimeAsync(1);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(onUploadFile).toHaveBeenCalledTimes(2);
    jest.useRealTimers();
  });

  it('stops a scheduled upload retry when the comment is submitted', async () => {
    jest.useFakeTimers();
    const nowEpochMs = Date.UTC(2026, 11, 13, 16, 39, 0);
    const retryNotBeforeEpochMs = nowEpochMs + 10 * 60 * 1000;
    jest.setSystemTime(nowEpochMs);
    const file = new File(['image'], 'submitted.png', { type: 'image/png' });
    const onUploadFile = jest
      .fn<Promise<string>, [File | File[]]>()
      .mockResolvedValue(
        JSON.stringify([
          {
            fileName: file.name,
            status: 'failed',
            rateLimited: true,
            retryNotBeforeEpochMs,
          },
        ]),
      );
    const view = render(
      <ConsoleCommentComposer
        initiallyOpen
        onSubmit={submitComment}
        onUploadFile={onUploadFile}
      />,
    );

    fireEvent.change(view.getByLabelText('Attach files'), {
      target: { files: [file] },
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    fireEvent.change(view.getByRole('textbox'), {
      target: { value: 'Submitted comment' },
    });
    fireEvent.click(view.getByText('Comment'));
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
      await jest.advanceTimersByTimeAsync(retryNotBeforeEpochMs - nowEpochMs);
    });

    expect(onUploadFile).toHaveBeenCalledTimes(1);
    jest.useRealTimers();
  });

  it('does not re-arm a retry for an upload that was still in flight when the comment was submitted', async () => {
    jest.useFakeTimers();
    const nowEpochMs = Date.UTC(2026, 11, 13, 16, 39, 0);
    const retryNotBeforeEpochMs = nowEpochMs + 10 * 60 * 1000;
    jest.setSystemTime(nowEpochMs);
    const file = new File(['image'], 'a.png', { type: 'image/png' });
    let resolveUpload: (result: string) => void = () => undefined;
    const pendingUpload = new Promise<string>((resolve) => {
      resolveUpload = resolve;
    });
    const onUploadFile = jest
      .fn<Promise<string>, [File | File[]]>()
      .mockReturnValue(pendingUpload);
    const view = render(
      <ConsoleCommentComposer
        initiallyOpen
        onSubmit={submitComment}
        onUploadFile={onUploadFile}
      />,
    );

    fireEvent.change(view.getByLabelText('Attach files'), {
      target: { files: [file] },
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    fireEvent.change(view.getByRole('textbox'), {
      target: { value: 'Submitted comment' },
    });
    fireEvent.click(view.getByText('Comment'));
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    resolveUpload(
      JSON.stringify([
        {
          fileName: file.name,
          status: 'failed',
          rateLimited: true,
          retryNotBeforeEpochMs,
        },
      ]),
    );
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
      await jest.advanceTimersByTimeAsync(retryNotBeforeEpochMs - nowEpochMs);
    });

    expect(onUploadFile).toHaveBeenCalledTimes(1);
    expect(view.getByRole('textbox')).not.toHaveValue(
      expect.stringContaining(file.name),
    );
    expect(view.getByRole('textbox')).not.toHaveValue(
      expect.stringContaining('![uploading'),
    );
    jest.useRealTimers();
  });

  it('does not overwrite what the user typed after a submit when a late upload result arrives', async () => {
    const file = new File(['image'], 'a.png', { type: 'image/png' });
    const uploadedMarkdown =
      '![a.png](https://github.com/user-attachments/assets/1)';
    let resolveUpload: (result: string) => void = () => undefined;
    const pendingUpload = new Promise<string>((resolve) => {
      resolveUpload = resolve;
    });
    const onUploadFile = jest
      .fn<Promise<string>, [File | File[]]>()
      .mockReturnValue(pendingUpload);
    const view = render(
      <ConsoleCommentComposer
        initiallyOpen
        onSubmit={submitComment}
        onUploadFile={onUploadFile}
      />,
    );

    fireEvent.change(view.getByLabelText('Attach files'), {
      target: { files: [file] },
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    fireEvent.change(view.getByRole('textbox'), {
      target: { value: 'first comment' },
    });
    fireEvent.click(view.getByText('Comment'));
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    fireEvent.change(view.getByRole('textbox'), {
      target: { value: 'next comment' },
    });

    resolveUpload(
      JSON.stringify([
        {
          fileName: file.name,
          status: 'uploaded',
          markdown: uploadedMarkdown,
        },
      ]),
    );
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(view.getByRole('textbox')).toHaveValue('next comment');
    expect(view.getByRole('textbox')).not.toHaveValue(
      expect.stringContaining(uploadedMarkdown),
    );
  });

  it('keeps the image when a submit made during an upload is refused', async () => {
    jest.useFakeTimers();
    const file = new File(['image'], 'a.png', { type: 'image/png' });
    const uploadedMarkdown =
      '![a.png](https://github.com/user-attachments/assets/1)';
    let resolveUpload: (result: string) => void = () => undefined;
    const pendingUpload = new Promise<string>((resolve) => {
      resolveUpload = resolve;
    });
    const onUploadFile = jest
      .fn<Promise<string>, [File | File[]]>()
      .mockReturnValue(pendingUpload);
    const onSubmit = jest.fn(async (): Promise<never> => {
      throw new Error('network down');
    });
    const view = render(
      <ConsoleCommentComposer
        initiallyOpen
        onSubmit={onSubmit}
        onUploadFile={onUploadFile}
      />,
    );

    fireEvent.change(view.getByLabelText('Attach files'), {
      target: { files: [file] },
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    fireEvent.change(view.getByRole('textbox'), {
      target: { value: 'Comment while uploading\n\n![uploading a.png]()' },
    });
    fireEvent.click(view.getByText('Comment'));
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(view.getByRole('alert')).toHaveTextContent('network down');

    resolveUpload(
      JSON.stringify([
        {
          fileName: file.name,
          status: 'uploaded',
          markdown: uploadedMarkdown,
        },
      ]),
    );
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    const value = (view.getByRole('textbox') as HTMLTextAreaElement).value;
    expect(value).toContain(uploadedMarkdown);
    expect(value).not.toContain('![uploading a.png]()');
    jest.useRealTimers();
  });

  it('keeps an upload result that arrives after a submit when the submit is then refused', async () => {
    const file = new File(['image'], 'a.png', { type: 'image/png' });
    const uploadedMarkdown =
      '![a.png](https://github.com/user-attachments/assets/1)';
    let resolveUpload: (result: string) => void = () => undefined;
    const pendingUpload = new Promise<string>((resolve) => {
      resolveUpload = resolve;
    });
    let rejectSubmit: (error: Error) => void = () => undefined;
    const pendingSubmit = new Promise<ConsoleComment>((_, reject) => {
      rejectSubmit = reject;
    });
    const onUploadFile = jest
      .fn<Promise<string>, [File | File[]]>()
      .mockReturnValue(pendingUpload);
    const onSubmit = jest
      .fn<Promise<ConsoleComment>, [string]>()
      .mockReturnValue(pendingSubmit);
    const view = render(
      <ConsoleCommentComposer
        initiallyOpen
        onSubmit={onSubmit}
        onUploadFile={onUploadFile}
      />,
    );

    fireEvent.change(view.getByRole('textbox'), {
      target: { value: 'Comment with image\n\n![uploading a.png]()' },
    });
    fireEvent.change(view.getByLabelText('Attach files'), {
      target: { files: [file] },
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    fireEvent.click(view.getByText('Comment'));
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    resolveUpload(
      JSON.stringify([
        {
          fileName: file.name,
          status: 'uploaded',
          markdown: uploadedMarkdown,
        },
      ]),
    );
    rejectSubmit(new Error('network down'));
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    const value = (view.getByRole('textbox') as HTMLTextAreaElement).value;
    expect(value.split(uploadedMarkdown)).toHaveLength(2);
    expect(value.split('![uploading a.png]()')).toHaveLength(2);
  });

  it('keeps a held upload result that arrives after a submit when the submit is then refused', async () => {
    const file = new File(['image'], 'a.png', { type: 'image/png' });
    const heldMarkdown = '![held upload a.png](held-attachment:h-1)';
    let resolveUpload: (result: string) => void = () => undefined;
    const pendingUpload = new Promise<string>((resolve) => {
      resolveUpload = resolve;
    });
    let rejectSubmit: (error: Error) => void = () => undefined;
    const pendingSubmit = new Promise<ConsoleComment>((_, reject) => {
      rejectSubmit = reject;
    });
    const onUploadFile = jest
      .fn<Promise<string>, [File | File[]]>()
      .mockReturnValue(pendingUpload);
    const onSubmit = jest
      .fn<Promise<ConsoleComment>, [string]>()
      .mockReturnValue(pendingSubmit);
    const view = render(
      <ConsoleCommentComposer
        initiallyOpen
        onSubmit={onSubmit}
        onUploadFile={onUploadFile}
      />,
    );

    fireEvent.change(view.getByRole('textbox'), {
      target: {
        value: 'Comment with held image\n\n![uploading a.png]()',
      },
    });
    fireEvent.change(view.getByLabelText('Attach files'), {
      target: { files: [file] },
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    fireEvent.click(view.getByText('Comment'));
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    resolveUpload(
      JSON.stringify([
        {
          fileName: file.name,
          status: 'held',
          markdown: heldMarkdown,
          retryNotBeforeEpochMs: Date.now() + 10 * 60 * 1000,
        },
      ]),
    );
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    rejectSubmit(new Error('held image waits'));
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    const value = (view.getByRole('textbox') as HTMLTextAreaElement).value;
    expect(value.split(heldMarkdown)).toHaveLength(2);
    expect(value.split('![uploading a.png]()')).toHaveLength(2);
  });

  it('resets the upload status when a submit is made during an upload', async () => {
    jest.useFakeTimers();
    const file = new File(['image'], 'a.png', { type: 'image/png' });
    let resolveUpload: (result: string) => void = () => undefined;
    const pendingUpload = new Promise<string>((resolve) => {
      resolveUpload = resolve;
    });
    const onUploadFile = jest
      .fn<Promise<string>, [File | File[]]>()
      .mockReturnValue(pendingUpload);
    const view = render(
      <ConsoleCommentComposer
        initiallyOpen
        onSubmit={submitComment}
        onUploadFile={onUploadFile}
      />,
    );

    fireEvent.change(view.getByLabelText('Attach files'), {
      target: { files: [file] },
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    fireEvent.change(view.getByRole('textbox'), {
      target: { value: 'Comment while uploading' },
    });
    fireEvent.click(view.getByText('Comment'));
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(view.queryByText(/Uploading/)).toBeNull();
    expect(view.getByLabelText('Attach files')).toBeEnabled();
    view.unmount();
    resolveUpload('');
    jest.useRealTimers();
  });

  it('does not retry a rate-limited upload that finishes after the composer unmounted', async () => {
    jest.useFakeTimers();
    const nowEpochMs = Date.UTC(2026, 11, 13, 16, 39, 0);
    const retryNotBeforeEpochMs = nowEpochMs + 10 * 60 * 1000;
    jest.setSystemTime(nowEpochMs);
    const file = new File(['image'], 'a.png', { type: 'image/png' });
    let resolveUpload: (result: string) => void = () => undefined;
    const pendingUpload = new Promise<string>((resolve) => {
      resolveUpload = resolve;
    });
    const onUploadFile = jest
      .fn<Promise<string>, [File | File[]]>()
      .mockReturnValue(pendingUpload);
    const view = render(
      <ConsoleCommentComposer
        initiallyOpen
        onSubmit={submitComment}
        onUploadFile={onUploadFile}
      />,
    );

    fireEvent.change(view.getByLabelText('Attach files'), {
      target: { files: [file] },
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    view.unmount();
    resolveUpload(
      JSON.stringify([
        {
          fileName: file.name,
          status: 'failed',
          rateLimited: true,
          retryNotBeforeEpochMs,
        },
      ]),
    );
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
      await jest.advanceTimersByTimeAsync(retryNotBeforeEpochMs - nowEpochMs);
    });

    expect(onUploadFile).toHaveBeenCalledTimes(1);
    jest.useRealTimers();
  });

  it('retries a held image again after a submit that failed', async () => {
    jest.useFakeTimers();
    const initialDraft = '![held upload a.png](held-attachment:h-1)';
    const onRetryHeldUpload = jest.fn<Promise<string>, [string]>();
    const onSubmit = jest.fn(async (): Promise<never> => {
      throw new Error('network down');
    });
    const view = render(
      <ConsoleCommentComposer
        initiallyOpen
        initialDraft={initialDraft}
        onSubmit={onSubmit}
        onRetryHeldUpload={onRetryHeldUpload}
      />,
    );

    fireEvent.click(view.getByText('Comment'));
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(view.getByRole('alert')).toHaveTextContent('network down');
    expect(view.getByRole('textbox')).toHaveValue(initialDraft);

    await act(async () => {
      await jest.advanceTimersByTimeAsync(failedSubmitAutoRetryDelayMs(0));
      await Promise.resolve();
    });

    expect(onRetryHeldUpload).toHaveBeenCalledWith('h-1');
    jest.useRealTimers();
  });

  it('keeps retrying a rate-limited file when its retry call is refused once', async () => {
    jest.useFakeTimers();
    const nowEpochMs = Date.UTC(2026, 11, 13, 16, 39, 0);
    const retryNotBeforeEpochMs = nowEpochMs + 60 * 1000;
    jest.setSystemTime(nowEpochMs);
    const file = new File(['image'], 'refused.png', { type: 'image/png' });
    const retryDelayMs = failedSubmitAutoRetryDelayMs(0);
    const onUploadFile = jest
      .fn<Promise<string>, [File | File[]]>()
      .mockResolvedValueOnce(
        JSON.stringify([
          {
            fileName: file.name,
            status: 'failed',
            rateLimited: true,
            retryNotBeforeEpochMs,
          },
        ]),
      )
      .mockRejectedValueOnce(
        new Error('a pending upload with the same file name is still running'),
      )
      .mockResolvedValueOnce(JSON.stringify([]));
    const view = render(
      <ConsoleCommentComposer
        initiallyOpen
        onSubmit={submitComment}
        onUploadFile={onUploadFile}
      />,
    );

    fireEvent.change(view.getByLabelText('Attach files'), {
      target: { files: [file] },
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    await act(async () => {
      await jest.advanceTimersByTimeAsync(retryNotBeforeEpochMs - nowEpochMs);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(onUploadFile).toHaveBeenCalledTimes(2);

    await act(async () => {
      await jest.advanceTimersByTimeAsync(retryDelayMs - 1);
    });
    expect(onUploadFile).toHaveBeenCalledTimes(2);
    await act(async () => {
      await jest.advanceTimersByTimeAsync(1);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(onUploadFile).toHaveBeenCalledTimes(3);
    jest.useRealTimers();
  });

  it('stops retrying a file after a bounded number of refused attempts', async () => {
    jest.useFakeTimers();
    const nowEpochMs = Date.UTC(2026, 11, 13, 16, 39, 0);
    const retryNotBeforeEpochMs = nowEpochMs + 60 * 1000;
    jest.setSystemTime(nowEpochMs);
    const file = new File(['image'], 'a.png', { type: 'image/png' });
    const onUploadFile = jest
      .fn<Promise<string>, [File | File[]]>()
      .mockResolvedValueOnce(
        JSON.stringify([
          {
            fileName: file.name,
            status: 'failed',
            rateLimited: true,
            retryNotBeforeEpochMs,
          },
        ]),
      )
      .mockRejectedValue(
        new Error('a pending upload with the same file name is still running'),
      );
    const view = render(
      <ConsoleCommentComposer
        initiallyOpen
        onSubmit={submitComment}
        onUploadFile={onUploadFile}
      />,
    );

    fireEvent.change(view.getByLabelText('Attach files'), {
      target: { files: [file] },
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    for (let hour = 0; hour < 24; hour++) {
      await act(async () => {
        await jest.advanceTimersByTimeAsync(60 * 60 * 1000);
        await Promise.resolve();
        await Promise.resolve();
      });
    }

    expect(onUploadFile.mock.calls.length).toBeLessThanOrEqual(6);
    expect(view.getByRole('alert')).toHaveTextContent(file.name);
    jest.useRealTimers();
  });

  it('shows the waiting status while the first upload is still waiting for its retry time', async () => {
    jest.useFakeTimers();
    const nowEpochMs = Date.UTC(2026, 11, 13, 16, 39, 0);
    const retryNotBeforeEpochMs = Date.UTC(2026, 11, 13, 16, 40, 0);
    jest.setSystemTime(nowEpochMs);
    const file = new File(['image'], 'a.png', { type: 'image/png' });
    const heldMarkdown = '![held upload a.png](held-attachment:h-1)';
    const onUploadFile = jest
      .fn<Promise<string>, [File | File[]]>()
      .mockResolvedValueOnce(
        JSON.stringify([
          {
            fileName: file.name,
            status: 'held',
            markdown: heldMarkdown,
            retryNotBeforeEpochMs,
          },
        ]),
      );
    const view = render(
      <ConsoleCommentComposer
        initiallyOpen
        onSubmit={submitComment}
        onUploadFile={onUploadFile}
      />,
    );

    fireEvent.change(view.getByLabelText('Attach files'), {
      target: { files: [file] },
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(view.getByRole('status')).toHaveTextContent('16:40');
    expect(view.queryByRole('alert')).toBeNull();
    expect(view.getByRole('status')).not.toHaveTextContent(/^Uploading/);
    expect(view.getByRole('textbox')).toHaveValue(`${heldMarkdown}\n`);
    jest.useRealTimers();
  });

  it('retries every rate-limited batch at its own time', async () => {
    jest.useFakeTimers();
    const nowEpochMs = Date.UTC(2026, 11, 13, 16, 39, 0);
    const firstRetryEpochMs = Date.UTC(2026, 11, 13, 16, 40, 0);
    const secondRetryEpochMs = Date.UTC(2026, 11, 13, 16, 41, 0);
    jest.setSystemTime(nowEpochMs);
    const firstFile = new File(['image'], 'a.png', { type: 'image/png' });
    const secondFile = new File(['image'], 'b.png', { type: 'image/png' });
    const onUploadFile = jest
      .fn<Promise<string>, [File | File[]]>()
      .mockResolvedValueOnce(
        JSON.stringify([
          {
            fileName: firstFile.name,
            status: 'failed',
            rateLimited: true,
            retryNotBeforeEpochMs: firstRetryEpochMs,
          },
        ]),
      )
      .mockResolvedValueOnce(
        JSON.stringify([
          {
            fileName: secondFile.name,
            status: 'failed',
            rateLimited: true,
            retryNotBeforeEpochMs: secondRetryEpochMs,
          },
        ]),
      );
    const view = render(
      <ConsoleCommentComposer
        initiallyOpen
        onSubmit={submitComment}
        onUploadFile={onUploadFile}
      />,
    );

    fireEvent.change(view.getByLabelText('Attach files'), {
      target: { files: [firstFile] },
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    fireEvent.change(view.getByLabelText('Attach files'), {
      target: { files: [secondFile] },
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    await act(async () => {
      await jest.advanceTimersByTimeAsync(firstRetryEpochMs - nowEpochMs);
    });
    expect(onUploadFile.mock.calls[2]?.[0]).toBe(firstFile);

    await act(async () => {
      await jest.advanceTimersByTimeAsync(
        secondRetryEpochMs - firstRetryEpochMs,
      );
      await Promise.resolve();
    });
    expect(onUploadFile.mock.calls[3]?.[0]).toBe(secondFile);
    jest.useRealTimers();
  });

  it('keeps a first batch retry when a second rate-limited batch is scheduled', async () => {
    jest.useFakeTimers();
    const nowEpochMs = Date.UTC(2026, 11, 13, 16, 39, 0);
    const firstRetryEpochMs = Date.UTC(2026, 11, 13, 16, 40, 0);
    const secondRetryEpochMs = Date.UTC(2026, 11, 13, 16, 41, 0);
    jest.setSystemTime(nowEpochMs);
    const firstFile = new File(['image'], 'c.png', { type: 'image/png' });
    const secondFile = new File(['image'], 'd.png', { type: 'image/png' });
    const onUploadFile = jest
      .fn<Promise<string>, [File | File[]]>()
      .mockResolvedValueOnce(
        JSON.stringify([
          {
            fileName: firstFile.name,
            status: 'failed',
            rateLimited: true,
            retryNotBeforeEpochMs: firstRetryEpochMs,
          },
        ]),
      )
      .mockResolvedValueOnce(
        JSON.stringify([
          {
            fileName: secondFile.name,
            status: 'failed',
            rateLimited: true,
            retryNotBeforeEpochMs: secondRetryEpochMs,
          },
        ]),
      );
    const view = render(
      <ConsoleCommentComposer
        initiallyOpen
        onSubmit={submitComment}
        onUploadFile={onUploadFile}
      />,
    );

    fireEvent.change(view.getByLabelText('Attach files'), {
      target: { files: [firstFile] },
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    fireEvent.change(view.getByLabelText('Attach files'), {
      target: { files: [secondFile] },
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    await act(async () => {
      await jest.advanceTimersByTimeAsync(firstRetryEpochMs - nowEpochMs);
      await Promise.resolve();
    });
    expect(onUploadFile.mock.calls[2]?.[0]).toBe(firstFile);

    await act(async () => {
      await jest.advanceTimersByTimeAsync(
        secondRetryEpochMs - firstRetryEpochMs,
      );
      await Promise.resolve();
    });
    expect(onUploadFile.mock.calls[3]?.[0]).toBe(secondFile);
    jest.useRealTimers();
  });

  it('shows a neutral waiting status for a held image with its retry time and uploads it again at that time', async () => {
    jest.useFakeTimers();
    const nowEpochMs = Date.UTC(2026, 11, 13, 16, 39, 0);
    const retryNotBeforeEpochMs = Date.UTC(2026, 11, 13, 16, 40, 0);
    jest.setSystemTime(nowEpochMs);
    const file = new File(['image'], 'a.png', { type: 'image/png' });
    const onUploadFile = jest
      .fn<Promise<string>, [File | File[]]>()
      .mockResolvedValueOnce(
        JSON.stringify([
          {
            fileName: file.name,
            status: 'held',
            markdown: '![held upload a.png](held-attachment:h-1)',
            retryNotBeforeEpochMs,
          },
        ]),
      )
      .mockResolvedValueOnce(
        JSON.stringify([
          {
            fileName: file.name,
            status: 'uploaded',
            markdown: '![a.png](https://github.com/user-attachments/assets/1)',
          },
        ]),
      );
    const view = render(
      <ConsoleCommentComposer
        initiallyOpen
        onSubmit={submitComment}
        onUploadFile={onUploadFile}
      />,
    );

    fireEvent.change(view.getByLabelText('Attach files'), {
      target: { files: [file] },
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(view.getByRole('status')).toHaveTextContent('16:40');
    expect(view.queryByRole('alert')).toBeNull();
    expect(view.getByRole('textbox')).toHaveValue(
      '![held upload a.png](held-attachment:h-1)\n',
    );
    expect(onUploadFile).toHaveBeenCalledTimes(1);

    await act(async () => {
      await jest.advanceTimersByTimeAsync(
        retryNotBeforeEpochMs - nowEpochMs - 1,
      );
    });
    expect(onUploadFile).toHaveBeenCalledTimes(1);

    await act(async () => {
      await jest.advanceTimersByTimeAsync(1);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(onUploadFile).toHaveBeenCalledTimes(2);
    expect(
      onUploadFile.mock.calls[onUploadFile.mock.calls.length - 1]?.[0],
    ).toBe(file);
    expect(view.getByRole('textbox')).toHaveValue(
      '![a.png](https://github.com/user-attachments/assets/1)\n',
    );
    expect(view.getByRole('textbox')).not.toHaveValue(
      expect.stringContaining('held-attachment:h-1'),
    );
    expect(view.queryByRole('alert')).toBeNull();
    jest.useRealTimers();
  });

  it('keeps retrying a held image while the server keeps rate limiting it, without an error', async () => {
    jest.useFakeTimers();
    const nowEpochMs = Date.UTC(2026, 11, 13, 16, 39, 0);
    const file = new File(['image'], 'a.png', { type: 'image/png' });
    jest.setSystemTime(nowEpochMs);
    const onUploadFile = jest
      .fn<Promise<string>, [File | File[]]>()
      .mockResolvedValueOnce(
        JSON.stringify([
          {
            fileName: file.name,
            status: 'held',
            markdown: '![held upload a.png](held-attachment:h-1)',
            retryNotBeforeEpochMs: nowEpochMs + 60 * 1000,
          },
        ]),
      )
      .mockImplementation(async () =>
        JSON.stringify([
          {
            fileName: file.name,
            status: 'failed',
            rateLimited: true,
            retryNotBeforeEpochMs: Date.now() + 60 * 1000,
          },
        ]),
      );
    const view = render(
      <ConsoleCommentComposer
        initiallyOpen
        onSubmit={submitComment}
        onUploadFile={onUploadFile}
      />,
    );

    fireEvent.change(view.getByLabelText('Attach files'), {
      target: { files: [file] },
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(view.queryByRole('alert')).toBeNull();
    for (let retry = 0; retry < 8; retry += 1) {
      await act(async () => {
        await jest.advanceTimersByTimeAsync(60 * 1000);
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(view.queryByRole('alert')).toBeNull();
    }
    expect(onUploadFile.mock.calls.length).toBeGreaterThanOrEqual(7);
    jest.useRealTimers();
  });

  it('shows a permanent upload failure at once and does not retry it', async () => {
    jest.useFakeTimers();
    const file = new File(['image'], 'a.png', { type: 'image/png' });
    const onUploadFile = jest.fn<Promise<string>, [File | File[]]>(() =>
      Promise.resolve(
        JSON.stringify([
          {
            fileName: file.name,
            status: 'failed',
            permanent: true,
            error: 'file type is not accepted',
          },
        ]),
      ),
    );
    const view = render(
      <ConsoleCommentComposer
        initiallyOpen
        onSubmit={submitComment}
        onUploadFile={onUploadFile}
      />,
    );

    fireEvent.change(view.getByLabelText('Attach files'), {
      target: { files: [file] },
    });
    await expect(view.findByRole('alert')).resolves.toHaveTextContent(
      'file type is not accepted',
    );
    await act(async () => {
      await jest.advanceTimersByTimeAsync(60 * 60 * 1000);
    });
    expect(onUploadFile).toHaveBeenCalledTimes(1);
    jest.useRealTimers();
  });

  it('retries a held image found in the draft after the composer is mounted again', async () => {
    jest.useFakeTimers();
    const initialDraft = '![held upload a.png](held-attachment:h-1)';
    const onRetryHeldUpload = jest
      .fn<Promise<string>, [string]>()
      .mockResolvedValue(
        JSON.stringify([
          {
            fileName: 'a.png',
            status: 'uploaded',
            markdown: '![a.png](https://github.com/user-attachments/assets/2)',
          },
        ]),
      );
    const composerProps: ComponentProps<typeof ConsoleCommentComposer> & {
      onRetryHeldUpload: (heldId: string) => Promise<string>;
    } = {
      initiallyOpen: true,
      initialDraft,
      onSubmit: submitComment,
      onRetryHeldUpload,
    };

    const firstView = render(<ConsoleCommentComposer {...composerProps} />);
    firstView.unmount();
    const view = render(<ConsoleCommentComposer {...composerProps} />);

    const retryDelayMs = failedSubmitAutoRetryDelayMs(0);
    await act(async () => {
      await jest.advanceTimersByTimeAsync(retryDelayMs - 1);
    });
    expect(onRetryHeldUpload).not.toHaveBeenCalled();

    await act(async () => {
      await jest.advanceTimersByTimeAsync(1);
      await Promise.resolve();
    });
    expect(onRetryHeldUpload).toHaveBeenCalledTimes(1);
    expect(onRetryHeldUpload).toHaveBeenCalledWith('h-1');
    expect(view.getByRole('textbox')).toHaveValue(
      '![a.png](https://github.com/user-attachments/assets/2)',
    );
    expect(view.getByRole('textbox')).not.toHaveValue(
      expect.stringContaining('held-attachment:h-1'),
    );
    jest.useRealTimers();
  });

  it('runs one retry per held image when the retry callback changes identity on every render', async () => {
    jest.useFakeTimers();
    const retryNotBeforeEpochMs = Date.now() + 10 * 60 * 1000;
    const onRetryHeldUpload = jest
      .fn<Promise<string>, [string]>()
      .mockResolvedValue(
        JSON.stringify([
          {
            fileName: 'a.png',
            status: 'failed',
            rateLimited: true,
            retryNotBeforeEpochMs,
          },
        ]),
      );
    const view = render(
      <ConsoleCommentComposer
        initiallyOpen
        initialDraft="![held upload a.png](held-attachment:h-1)"
        onSubmit={submitComment}
        onRetryHeldUpload={(heldId) => onRetryHeldUpload(heldId)}
      />,
    );

    for (let renderCount = 0; renderCount < 5; renderCount++) {
      view.rerender(
        <ConsoleCommentComposer
          initiallyOpen
          initialDraft="![held upload a.png](held-attachment:h-1)"
          onSubmit={submitComment}
          onRetryHeldUpload={(heldId) => onRetryHeldUpload(heldId)}
        />,
      );
    }

    await act(async () => {
      await jest.advanceTimersByTimeAsync(failedSubmitAutoRetryDelayMs(0));
      await Promise.resolve();
    });

    expect(onRetryHeldUpload).toHaveBeenCalledTimes(1);
    expect(onRetryHeldUpload).toHaveBeenCalledWith('h-1');
    jest.useRealTimers();
  });

  it('pairs a held result with the same-named file by position', async () => {
    jest.useFakeTimers();
    const nowEpochMs = Date.UTC(2026, 11, 13, 16, 39, 0);
    const retryNotBeforeEpochMs = Date.UTC(2026, 11, 13, 16, 40, 0);
    jest.setSystemTime(nowEpochMs);
    const firstFile = new File(['first'], 'a.png', { type: 'image/png' });
    const secondFile = new File(['second'], 'a.png', { type: 'image/png' });
    const onUploadFile = jest
      .fn<Promise<string>, [File | File[]]>()
      .mockResolvedValueOnce(
        JSON.stringify([
          {
            fileName: 'a.png',
            status: 'uploaded',
            markdown: '![a.png](https://github.com/user-attachments/assets/1)',
          },
          {
            fileName: 'a.png',
            status: 'held',
            markdown: '![held upload a.png](held-attachment:h-2)',
            retryNotBeforeEpochMs,
          },
        ]),
      )
      .mockResolvedValueOnce(
        JSON.stringify([
          {
            fileName: 'a.png',
            status: 'uploaded',
            markdown: '![a.png](https://github.com/user-attachments/assets/2)',
          },
        ]),
      );
    const view = render(
      <ConsoleCommentComposer
        initiallyOpen
        onSubmit={submitComment}
        onUploadFile={onUploadFile}
      />,
    );

    fireEvent.change(view.getByLabelText('Attach files'), {
      target: { files: [firstFile, secondFile] },
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    await act(async () => {
      await jest.advanceTimersByTimeAsync(retryNotBeforeEpochMs - nowEpochMs);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(onUploadFile).toHaveBeenCalledTimes(2);
    const retryArgument = onUploadFile.mock.calls[1][0];
    const retryFiles = Array.isArray(retryArgument)
      ? retryArgument
      : [retryArgument];
    expect(retryFiles).toHaveLength(1);
    expect(retryFiles[0]).toBe(secondFile);
    expect(view.getByRole('textbox')).toHaveValue(
      '![a.png](https://github.com/user-attachments/assets/1)\n![a.png](https://github.com/user-attachments/assets/2)\n',
    );
    jest.useRealTimers();
  });

  it('retries the rate-limited second file when the first same-named file is held', async () => {
    jest.useFakeTimers();
    const nowEpochMs = Date.UTC(2026, 11, 13, 16, 39, 0);
    const firstRetryEpochMs = Date.UTC(2026, 11, 13, 16, 40, 0);
    const secondRetryEpochMs = Date.UTC(2026, 11, 13, 16, 41, 0);
    jest.setSystemTime(nowEpochMs);
    const firstFile = new File(['first'], 'a.png', { type: 'image/png' });
    const secondFile = new File(['second'], 'a.png', { type: 'image/png' });
    const onUploadFile = jest
      .fn<Promise<string>, [File | File[]]>()
      .mockResolvedValueOnce(
        JSON.stringify([
          {
            fileName: 'a.png',
            status: 'held',
            markdown: '![held upload a.png](held-attachment:h-1)',
            retryNotBeforeEpochMs: firstRetryEpochMs,
          },
          {
            fileName: 'a.png',
            status: 'failed',
            rateLimited: true,
            retryNotBeforeEpochMs: secondRetryEpochMs,
            error: 'HTTP 429',
          },
        ]),
      )
      .mockResolvedValueOnce(
        JSON.stringify([
          {
            fileName: 'a.png',
            status: 'uploaded',
            markdown: '![a.png](https://example.test/first)',
          },
        ]),
      )
      .mockResolvedValueOnce(
        JSON.stringify([
          {
            fileName: 'a.png',
            status: 'uploaded',
            markdown: '![a.png](https://example.test/second)',
          },
        ]),
      );
    const view = render(
      <ConsoleCommentComposer
        initiallyOpen
        onSubmit={submitComment}
        onUploadFile={onUploadFile}
      />,
    );

    fireEvent.change(view.getByLabelText('Attach files'), {
      target: { files: [firstFile, secondFile] },
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    await act(async () => {
      await jest.advanceTimersByTimeAsync(firstRetryEpochMs - nowEpochMs);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(
      onUploadFile.mock.calls.slice(1).some(([files]) => {
        const retryFiles = Array.isArray(files) ? files : [files];
        return retryFiles.length === 1 && retryFiles[0] === firstFile;
      }),
    ).toBe(true);
    expect(
      onUploadFile.mock.calls.slice(1).some(([files]) => {
        const retryFiles = Array.isArray(files) ? files : [files];
        return retryFiles.some((file) => file === secondFile);
      }),
    ).toBe(false);

    await act(async () => {
      await jest.advanceTimersByTimeAsync(
        secondRetryEpochMs - firstRetryEpochMs,
      );
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(
      onUploadFile.mock.calls.slice(1).some(([files]) => {
        const retryFiles = Array.isArray(files) ? files : [files];
        return retryFiles.some((file) => file === secondFile);
      }),
    ).toBe(true);
    jest.useRealTimers();
  });

  it('retries only the rate-limited file of a multi-file selection', async () => {
    jest.useFakeTimers();
    const nowEpochMs = Date.UTC(2026, 11, 13, 16, 39, 0);
    const retryNotBeforeEpochMs = Date.UTC(2026, 11, 13, 16, 40, 0);
    jest.setSystemTime(nowEpochMs);
    const files = ['a.png', 'b.png'].map(
      (fileName) => new File(['image'], fileName, { type: 'image/png' }),
    );
    const onUploadFile = jest
      .fn<Promise<string>, [File | File[]]>()
      .mockResolvedValueOnce(
        JSON.stringify([
          {
            fileName: 'a.png',
            status: 'uploaded',
            markdown: '![a.png](https://github.com/user-attachments/assets/1)',
          },
          {
            fileName: 'b.png',
            status: 'failed',
            rateLimited: true,
            retryNotBeforeEpochMs,
            error: 'HTTP 429',
          },
        ]),
      )
      .mockResolvedValueOnce(JSON.stringify([]));
    const view = render(
      <ConsoleCommentComposer
        initiallyOpen
        onSubmit={submitComment}
        onUploadFile={onUploadFile}
      />,
    );

    fireEvent.change(view.getByLabelText('Attach files'), {
      target: { files },
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(onUploadFile).toHaveBeenCalledTimes(1);
    expect(view.getByRole('textbox')).toHaveValue(
      '![a.png](https://github.com/user-attachments/assets/1)\n',
    );

    await act(async () => {
      await jest.advanceTimersByTimeAsync(retryNotBeforeEpochMs - nowEpochMs);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(onUploadFile).toHaveBeenCalledTimes(2);
    const retryArgument = onUploadFile.mock.calls[1][0];
    const retryFiles = Array.isArray(retryArgument)
      ? retryArgument
      : [retryArgument];
    expect(retryFiles.map((file) => file.name)).toEqual(['b.png']);
    expect(view.getByRole('textbox')).toHaveValue(
      '![a.png](https://github.com/user-attachments/assets/1)\n',
    );
    jest.useRealTimers();
  });

  it('does not retry a held image whose marker was removed from the draft', async () => {
    jest.useFakeTimers();
    const onRetryHeldUpload = jest
      .fn<Promise<string>, [string]>()
      .mockResolvedValue(
        JSON.stringify([
          {
            fileName: 'a.png',
            status: 'failed',
            rateLimited: true,
            retryNotBeforeEpochMs: Date.now() + 10 * 60 * 1000,
          },
        ]),
      );
    const view = render(
      <ConsoleCommentComposer
        initiallyOpen
        initialDraft="![held upload a.png](held-attachment:h-1)"
        onSubmit={submitComment}
        onRetryHeldUpload={onRetryHeldUpload}
      />,
    );
    fireEvent.change(view.getByRole('textbox'), { target: { value: '' } });

    await act(async () => {
      await jest.advanceTimersByTimeAsync(failedSubmitAutoRetryDelayMs(0));
      await Promise.resolve();
    });

    expect(onRetryHeldUpload).not.toHaveBeenCalled();
    jest.useRealTimers();
  });

  it('shows a permanent failure of a held retry at once', async () => {
    jest.useFakeTimers();
    const onRetryHeldUpload = jest
      .fn<Promise<string>, [string]>()
      .mockResolvedValue(
        JSON.stringify([
          {
            fileName: 'a.png',
            status: 'failed',
            permanent: true,
            error: 'file type is not accepted',
          },
        ]),
      );
    const view = render(
      <ConsoleCommentComposer
        initiallyOpen
        initialDraft="![held upload a.png](held-attachment:h-1)"
        onSubmit={submitComment}
        onRetryHeldUpload={onRetryHeldUpload}
      />,
    );

    await act(async () => {
      await jest.advanceTimersByTimeAsync(failedSubmitAutoRetryDelayMs(0));
      await Promise.resolve();
    });

    expect(view.getByRole('alert')).toHaveTextContent(
      'file type is not accepted',
    );
    expect(onRetryHeldUpload).toHaveBeenCalledTimes(1);
    jest.useRealTimers();
  });

  it('keeps a permanent upload failure as an alert with the file and reason', async () => {
    const files = ['blocked.png', 'another-blocked.png'].map(
      (fileName) => new File(['image'], fileName, { type: 'image/png' }),
    );
    const onUploadFile = jest.fn(async (): Promise<string> =>
      JSON.stringify([
        {
          fileName: files[0].name,
          status: 'failed',
          permanent: true,
          error: 'unsupported image type',
        },
        {
          fileName: files[1].name,
          status: 'failed',
          permanent: true,
          error: 'image exceeds the size limit',
        },
      ]),
    );
    const view = render(
      <ConsoleCommentComposer
        initiallyOpen
        onSubmit={submitComment}
        onUploadFile={onUploadFile}
      />,
    );
    fireEvent.change(view.getByLabelText('Attach files'), {
      target: { files },
    });

    const alert = await view.findByRole('alert');
    expect(alert).toHaveTextContent('Upload failed');
    expect(alert).toHaveTextContent(`${files[0].name}: unsupported image type`);
    expect(alert).toHaveTextContent(
      `${files[1].name}: image exceeds the size limit`,
    );
    expect(view.queryByText(`Uploading ${files[0].name}…`)).toBeNull();
    expect(view.queryByText(`Uploading ${files[1].name}…`)).toBeNull();
  });
});
