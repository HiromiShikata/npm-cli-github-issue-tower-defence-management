import { fireEvent, render } from '@testing-library/react';
import type { ConsoleCreateTaskProject } from '../../logic/createTaskProject';
import { ConsoleCommentList } from './ConsoleCommentList';

const now = Date.parse('2026-06-19T12:00:00.000Z');

const comment = {
  id: 1,
  author: 'HiromiShikata',
  body: 'Please split the token validation into its own tested function.',
  createdAt: '2026-06-17T06:12:40.000Z',
};

const acmeProject: ConsoleCreateTaskProject = {
  pjcode: 'acme',
  nameWithOwner: 'acme-org/acme-repo',
  storyEntries: [],
  agentOptions: [],
};

describe('ConsoleCommentList comment-opened create-task dialog', () => {
  it('captures the displayed project when the dialog opens and reports the dialog as open until it is unmounted', () => {
    const captureProject = jest.fn(() => acmeProject);
    const setDialogOpen = jest.fn();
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
        createTaskBridge={{ captureProject, setDialogOpen }}
      />,
    );

    fireEvent.click(
      getByTitle('Create workflow improvement issue from this comment'),
    );

    expect(captureProject).toHaveBeenCalledTimes(1);
    expect(setDialogOpen).toHaveBeenLastCalledWith(true);

    unmount();

    expect(setDialogOpen).toHaveBeenLastCalledWith(false);
  });
});
