import { fireEvent, render } from '@testing-library/react';
import { ConsoleCommentComposer } from './ConsoleCommentComposer';

describe('ConsoleCommentComposer new comment notice', () => {
  it('shows the arrival near the reply box and keeps the typed reply', () => {
    const onSubmit = jest.fn();
    const { getByPlaceholderText, getByText, rerender } = render(
      <ConsoleCommentComposer
        initiallyOpen
        initialDraft=""
        onSubmit={onSubmit}
      />,
    );
    const textarea = getByPlaceholderText('Leave a comment…');
    fireEvent.change(textarea, { target: { value: 'my unfinished reply' } });

    rerender(
      <ConsoleCommentComposer
        initiallyOpen
        initialDraft=""
        newCommentCount={2}
        onSubmit={onSubmit}
      />,
    );

    expect({
      notice:
        getByText('新しいコメントが 2 件届きました').getAttribute('aria-live'),
      draft: (getByPlaceholderText('Leave a comment…') as HTMLTextAreaElement)
        .value,
    }).toEqual({
      notice: 'polite',
      draft: 'my unfinished reply',
    });
  });

  it('shows no notice when no comment arrived', () => {
    const { queryByText } = render(
      <ConsoleCommentComposer
        initiallyOpen
        initialDraft=""
        newCommentCount={0}
        onSubmit={jest.fn()}
      />,
    );
    expect(queryByText(/新しいコメント/)).toBeNull();
  });
});
