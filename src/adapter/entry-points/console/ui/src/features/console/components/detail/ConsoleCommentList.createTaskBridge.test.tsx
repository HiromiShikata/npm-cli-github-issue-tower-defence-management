import { fireEvent, render } from '@testing-library/react';
import { ConsoleCommentList } from './ConsoleCommentList';

const now = Date.parse('2026-06-19T12:00:00.000Z');

const comment = {
  id: 1,
  author: 'HiromiShikata',
  body: 'Please split the token validation into its own tested function.',
  createdAt: '2026-06-17T06:12:40.000Z',
};

describe('ConsoleCommentList comment-opened create-task dialog', () => {
  it('opens the create-task bridge when the dialog opens and closes it when the list unmounts', () => {
    const openDialog = jest.fn();
    const closeDialog = jest.fn();
    const { getByTitle, unmount } = render(
      <ConsoleCommentList
        comments={[comment]}
        isLoading={false}
        error={null}
        now={now}
        onCreateIssueFromComment={{
          onSubmitProject: jest.fn().mockResolvedValue(undefined),
          onSubmitWorkflow: jest.fn().mockResolvedValue(undefined),
        }}
        createTaskBridge={{
          openDialog,
          closeDialog,
          getSnapshot: () => null,
          isDisplayedProject: () => true,
        }}
      />,
    );

    fireEvent.click(
      getByTitle('Create workflow improvement issue from this comment'),
    );

    expect(openDialog).toHaveBeenCalledTimes(1);
    expect(closeDialog).not.toHaveBeenCalled();

    unmount();

    expect(closeDialog).toHaveBeenCalled();
  });
});
