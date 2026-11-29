import { CREATE_ISSUE_OPERATION_PATH } from '../lib/consoleApi';
import { createTaskOfflinePayloads } from './ConsolePage';

const params = {
  storyName: 'regular / WORKFLOW BLOCKER',
  agentOptionId: null,
  title: 'New task',
  body: 'Body text',
  files: [],
};

describe('createTaskOfflinePayloads', () => {
  it('builds one persistable create request keyed by the action id when there are no attachments', () => {
    expect(
      createTaskOfflinePayloads('acme', 'owner/repo', params, 'action-1'),
    ).toEqual([
      {
        itemUrl: 'https://github.com/owner/repo',
        projectItemId: '',
        itemNumber: 0,
        repo: 'owner/repo',
        nameWithOwner: 'owner/repo',
        isPr: false,
        apiPath: CREATE_ISSUE_OPERATION_PATH,
        requestBody: {
          pjcode: 'acme',
          title: 'New task',
          storyName: 'regular / WORKFLOW BLOCKER',
          nameWithOwner: 'owner/repo',
          agentOptionId: null,
          body: 'Body text',
          actionId: 'action-1',
        },
      },
    ]);
  });

  it('returns no payload when attachments are present, because file contents cannot be stored', () => {
    const file = new File(['x'], 'a.png', { type: 'image/png' });
    expect(
      createTaskOfflinePayloads(
        'acme',
        'owner/repo',
        { ...params, files: [file] },
        'action-2',
      ),
    ).toBeUndefined();
  });

  it('maps a missing story name and body to empty and null values', () => {
    const [payload] =
      createTaskOfflinePayloads(
        'acme',
        'owner/repo',
        { ...params, storyName: null, body: null },
        'action-3',
      ) ?? [];
    expect(payload?.requestBody).toMatchObject({ storyName: '', body: null });
  });
});
