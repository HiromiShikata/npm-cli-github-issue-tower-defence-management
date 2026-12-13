import { act, fireEvent, render, waitFor } from '@testing-library/react';
import type { ConsoleComment } from '../../logic/types';
import { ConsoleCommentComposer } from './ConsoleCommentComposer';

type Deferred<T> = {
  promise: Promise<T>;
  resolve: (value: T) => void;
};

const createDeferred = <T,>(): Deferred<T> => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((promiseResolve) => {
    resolve = promiseResolve;
  });
  return { promise, resolve };
};

const submittedComment = (body: string): ConsoleComment => ({
  id: 1,
  author: 'HiromiShikata',
  body,
  createdAt: '2026-06-19T11:58:00.000Z',
});

describe('ConsoleCommentComposer pending comment submission', () => {
  it('keeps the typed placeholder body available to the send boundary before clearing the draft', async () => {
    const onSubmit = jest.fn(async (body: string) => {
      expect(body).toBe('Keep this text\n\n![uploading screenshot.png]()');
      return submittedComment(body);
    });
    const { getByPlaceholderText, getByRole } = render(
      <ConsoleCommentComposer initiallyOpen onSubmit={onSubmit} />,
    );
    const textarea = getByPlaceholderText('Leave a comment…');

    fireEvent.change(textarea, {
      target: { value: 'Keep this text\n\n![uploading screenshot.png]()' },
    });
    fireEvent.click(getByRole('button', { name: 'Comment' }));

    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
  });

  it.each([
    ['leading spaces', '  a comment with leading spaces'],
    ['trailing spaces', 'a comment with trailing spaces  '],
  ])(
    'submits exactly the %s when Comment is pressed',
    async (_caseName, text) => {
      const onSubmit = jest.fn(async (body: string) => submittedComment(body));
      const { getByPlaceholderText, getByRole } = render(
        <ConsoleCommentComposer initiallyOpen onSubmit={onSubmit} />,
      );
      const textarea = getByPlaceholderText('Leave a comment…');

      fireEvent.change(textarea, { target: { value: text } });
      fireEvent.click(getByRole('button', { name: 'Comment' }));

      await waitFor(() => expect(onSubmit).toHaveBeenCalledWith(text.trim()));
    },
  );

  it('preserves text typed while an earlier Comment press is pending', async () => {
    const earlierSubmission = createDeferred<ConsoleComment>();
    const onSubmit = jest.fn(() => earlierSubmission.promise);
    const { getByPlaceholderText, getByRole } = render(
      <ConsoleCommentComposer initiallyOpen onSubmit={onSubmit} />,
    );
    const textarea = getByPlaceholderText('Leave a comment…');

    fireEvent.change(textarea, { target: { value: 'earlier text' } });
    fireEvent.click(getByRole('button', { name: 'Comment' }));
    fireEvent.change(textarea, { target: { value: 'later text' } });
    expect(textarea).toHaveValue('later text');

    await act(async () => {
      earlierSubmission.resolve(submittedComment('earlier text'));
      await earlierSubmission.promise;
    });

    expect(textarea).toHaveValue('later text');
  });

  it('does not restore a stale parent draft after a pending Comment press', async () => {
    const earlierSubmission = createDeferred<ConsoleComment>();
    const onSubmit = jest.fn(() => earlierSubmission.promise);
    const { getByPlaceholderText, getByRole, rerender } = render(
      <ConsoleCommentComposer initiallyOpen onSubmit={onSubmit} />,
    );
    const textarea = getByPlaceholderText('Leave a comment…');

    fireEvent.change(textarea, { target: { value: 'earlier text' } });
    fireEvent.click(getByRole('button', { name: 'Comment' }));
    fireEvent.change(textarea, { target: { value: 'later text' } });
    await act(async () => {
      rerender(
        <ConsoleCommentComposer
          initiallyOpen
          initialDraft="earlier text"
          onSubmit={onSubmit}
        />,
      );
      await Promise.resolve();
    });

    expect(textarea).toHaveValue('later text');
    await act(async () => {
      earlierSubmission.resolve(submittedComment('earlier text'));
      await earlierSubmission.promise;
    });
  });

  it('submits the preserved later text exactly once when Comment is pressed again', async () => {
    const earlierSubmission = createDeferred<ConsoleComment>();
    const onSubmit = jest
      .fn()
      .mockReturnValueOnce(earlierSubmission.promise)
      .mockImplementation(async (body: string) => submittedComment(body));
    const { getByPlaceholderText, getByRole } = render(
      <ConsoleCommentComposer initiallyOpen onSubmit={onSubmit} />,
    );
    const textarea = getByPlaceholderText('Leave a comment…');

    fireEvent.change(textarea, { target: { value: 'earlier text' } });
    fireEvent.click(getByRole('button', { name: 'Comment' }));
    fireEvent.change(textarea, { target: { value: 'later text' } });
    await act(async () => {
      earlierSubmission.resolve(submittedComment('earlier text'));
      await earlierSubmission.promise;
    });
    fireEvent.click(getByRole('button', { name: 'Comment' }));

    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalledTimes(2);
      expect(onSubmit).toHaveBeenLastCalledWith('later text');
    });
  });
});
