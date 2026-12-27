import { fireEvent, render } from '@testing-library/react';
import { ConsoleCommentComposer } from './ConsoleCommentComposer';

describe('ConsoleCommentComposer new comment notice', () => {
  it('shows the arrival near the reply box and keeps the typed reply', () => {
    const onSubmit = jest.fn();
    const { getByPlaceholderText, getByRole, rerender } = render(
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
      notice: getByRole('status').textContent,
      draft: (getByPlaceholderText('Leave a comment…') as HTMLTextAreaElement)
        .value,
    }).toEqual({
      notice: '新しいコメントが 2 件届きました',
      draft: 'my unfinished reply',
    });
  });

  it('shows no notice when no comment arrived', () => {
    const { queryByRole } = render(
      <ConsoleCommentComposer
        initiallyOpen
        initialDraft=""
        newCommentCount={0}
        onSubmit={jest.fn()}
      />,
    );
    expect(queryByRole('status')).toBeNull();
  });
});
