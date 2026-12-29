import { mock } from 'jest-mock-extended';
import { GithubStoryGateIssueRepository } from './GithubStoryGateIssueRepository';
import type { StatusChangeNotifier } from '../../domain/usecases/adapter-interfaces/StatusChangeNotifier';
import type { ProjectItemSingleSelectValueUpdate } from '../../domain/usecases/adapter-interfaces/StoryGateIssueRepository';

const ISSUE_URL = 'https://github.com/acme/widgets/issues/7';
const MADE_UP_TOKEN = 'made-up-token-0123456789';

const update = (
  overrides: Partial<ProjectItemSingleSelectValueUpdate>,
): ProjectItemSingleSelectValueUpdate => ({
  projectId: 'project-1',
  itemId: 'item-7',
  fieldId: 'status-field',
  optionId: 'opt-awaiting-owner',
  issueUrl: ISSUE_URL,
  ...overrides,
});

const graphqlOk = () =>
  new Response(
    JSON.stringify({
      data: { updateProjectV2ItemFieldValue: { projectV2Item: { id: 'item-7' } } },
    }),
    { status: 200 },
  );

describe('GithubStoryGateIssueRepository.updateProjectItemSingleSelectValue status-change notification', () => {
  let notifier: ReturnType<typeof mock<StatusChangeNotifier>>;

  beforeEach(() => {
    notifier = mock<StatusChangeNotifier>();
    notifier.notifyStatusChanged.mockResolvedValue(undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('notifies the console once with the issue URL after a successful Status write', async () => {
    jest.spyOn(globalThis, 'fetch').mockResolvedValue(graphqlOk());
    const repository = new GithubStoryGateIssueRepository(
      MADE_UP_TOKEN,
      async () => undefined,
      notifier,
    );

    await repository.updateProjectItemSingleSelectValue(
      update({ isStatusField: true }),
    );

    expect(notifier.notifyStatusChanged).toHaveBeenCalledTimes(1);
    expect(notifier.notifyStatusChanged).toHaveBeenCalledWith(ISSUE_URL);
  });

  it.each([
    { name: 'the field is not Status', overrides: { isStatusField: false } },
    { name: 'the flag is absent', overrides: {} },
  ])('sends no notification when $name', async ({ overrides }) => {
    jest.spyOn(globalThis, 'fetch').mockResolvedValue(graphqlOk());
    const repository = new GithubStoryGateIssueRepository(
      MADE_UP_TOKEN,
      async () => undefined,
      notifier,
    );

    await repository.updateProjectItemSingleSelectValue(update(overrides));

    expect(notifier.notifyStatusChanged).not.toHaveBeenCalled();
  });

  it('sends no notification when the GitHub write fails', async () => {
    jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(
        new Response(JSON.stringify({ errors: [{ message: 'boom' }] }), {
          status: 500,
        }),
      );
    const repository = new GithubStoryGateIssueRepository(
      MADE_UP_TOKEN,
      async () => undefined,
      notifier,
    );

    await expect(
      repository.updateProjectItemSingleSelectValue(
        update({ isStatusField: true }),
      ),
    ).rejects.toThrow();
    expect(notifier.notifyStatusChanged).not.toHaveBeenCalled();
  });
});
