import { CREATE_TASK_WITH_ATTACHMENTS_PATH } from '../hooks/consoleActionDelivery';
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
    const payloads = createTaskOfflinePayloads(
      'acme',
      'owner/repo',
      params,
      'action-1',
    );
    expect(payloads.every((payload) => payload.itemTitle === null)).toBe(true);
    expect(payloads).toEqual([
      {
        itemUrl: 'https://github.com/owner/repo',
        projectItemId: '',
        itemNumber: 0,
        itemTitle: null,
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

  it('builds the attachment request on the attachment path with the file count when attachments are present', () => {
    const file = new File(['x'], 'a.png', { type: 'image/png' });
    const [payload] = createTaskOfflinePayloads(
      'acme',
      'owner/repo',
      { ...params, files: [file] },
      'action-2',
    );
    expect(payload?.itemTitle).toBeNull();
    expect({
      apiPath: payload?.apiPath,
      attachmentCount: payload?.requestBody.attachmentCount,
      actionId: payload?.requestBody.actionId,
    }).toEqual({
      apiPath: CREATE_TASK_WITH_ATTACHMENTS_PATH,
      attachmentCount: 1,
      actionId: 'action-2',
    });
  });

  it('maps a missing story name and body to empty and null values', () => {
    const [payload] = createTaskOfflinePayloads(
      'acme',
      'owner/repo',
      { ...params, storyName: null, body: null },
      'action-3',
    );
    expect(payload?.itemTitle).toBeNull();
    expect(payload?.requestBody).toMatchObject({ storyName: '', body: null });
  });
});
