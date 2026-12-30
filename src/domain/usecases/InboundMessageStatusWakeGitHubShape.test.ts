const mockPost = jest.fn();

jest.mock('ky', () => {
  const actualKy: typeof import('ky') = jest.requireActual('ky');
  return {
    default: {
      post: mockPost,
      get: jest.fn(),
      put: jest.fn(),
      patch: jest.fn(),
      delete: jest.fn(),
      extend: jest.fn(),
      create: jest.fn(),
      stop: jest.fn(),
    },
    HTTPError: actualKy.HTTPError,
    __esModule: true,
  };
});

import { mock } from 'jest-mock-extended';
import type { InboundMessage } from '../entities/inboundMessage/InboundMessage';
import type { LocalStorageCacheRepository } from '../../adapter/repositories/LocalStorageCacheRepository';
import type { LocalStorageRepository } from '../../adapter/repositories/LocalStorageRepository';
import type { ApiV3IssueRepository } from '../../adapter/repositories/issue/ApiV3IssueRepository';
import { GraphqlProjectItemRepository } from '../../adapter/repositories/issue/GraphqlProjectItemRepository';
import type { ProjectRepository } from '../usecases/adapter-interfaces/ProjectRepository';
import type { RestIssueRepository } from '../../adapter/repositories/issue/RestIssueRepository';
import { ApiV3CheerioRestIssueRepository } from '../../adapter/repositories/issue/ApiV3CheerioRestIssueRepository';
import type { DateRepository } from '../usecases/adapter-interfaces/DateRepository';
import {
  AWAITING_OWNER_STATUS_NAME,
  TODO_STATUS_NAME,
} from '../entities/WorkflowStatus';
import { inboundStatusWakeDecisionOf } from '../services/inboundMessage/inboundStatusWakeTrigger';

const ISSUE_URL = 'https://github.com/example-org/example-repo/issues/1';
const STATUS_ENTERED_AT = '2026-12-29T01:00:00.000Z';
const MESSAGE_SENT_AT = '2026-12-29T02:00:00.000Z';

const mockJsonResponse = <T>(data: T) => ({
  json: jest.fn().mockResolvedValue(data),
});

const singleIssueGithubResponseOf = (status: string) => ({
  data: {
    repository: {
      issue: {
        number: 1,
        title: 'Inbound status wake',
        state: 'OPEN',
        stateReason: null,
        url: ISSUE_URL,
        body: 'body',
        createdAt: '2026-12-28T00:00:00.000Z',
        updatedAt: '2026-12-29T02:00:00.000Z',
        author: { login: 'human' },
        labels: { nodes: [] },
        assignees: { nodes: [] },
        repository: {
          nameWithOwner: 'example-org/example-repo',
          isArchived: false,
        },
        projectItems: {
          nodes: [
            {
              id: 'project-item-1',
              isArchived: false,
              project: { id: 'project-1' },
              fieldValues: {
                nodes: [
                  {
                    __typename: 'ProjectV2ItemFieldSingleSelectValue',
                    name: status,
                    optionId: `${status}-option-id`,
                    updatedAt: STATUS_ENTERED_AT,
                    field: { name: 'Status' },
                  },
                ],
              },
            },
          ],
        },
      },
      pullRequest: null,
    },
  },
});

const message = (): InboundMessage => ({
  messageId: 'message-1',
  channel: 'gmail',
  conversationId: 'conversation-1',
  senderAddress: 'counterparty@example-client.test',
  senderDisplayName: 'Counterparty Person',
  sentAtIso: MESSAGE_SENT_AT,
  subject: 'Follow-up',
  body: 'Please reply.',
  labelIds: [],
  isSentByMailbox: false,
});

const issueRepositoryOf = () => {
  const graphqlProjectItemRepository = new GraphqlProjectItemRepository(
    mock<LocalStorageRepository>(),
    'dummy-token',
  );
  const repository = new ApiV3CheerioRestIssueRepository(
    mock<ApiV3IssueRepository>(),
    mock<RestIssueRepository>(),
    graphqlProjectItemRepository,
    mock<LocalStorageCacheRepository>(),
    mock<ProjectRepository>(),
    mock<DateRepository>(),
    mock<LocalStorageRepository>(),
    'dummy-token',
    jest.fn().mockResolvedValue(undefined),
  );
  return repository;
};

const decisionForStatus = async (status: string) => {
  mockPost.mockReset();
  mockPost.mockReturnValueOnce(
    mockJsonResponse(singleIssueGithubResponseOf(status)),
  );
  const issue = await issueRepositoryOf().getIssueByUrl(ISSUE_URL, {
    bypassCache: true,
  });
  if (issue === null)
    throw new Error('The single-issue response returned no issue');
  return inboundStatusWakeDecisionOf({
    issue,
    targetStatusNames: [AWAITING_OWNER_STATUS_NAME, TODO_STATUS_NAME],
    message: message(),
    ownerSenderIds: ['owner@example.test'],
    ownMailboxDomains: ['fleet.example.test'],
    personToUs: true,
    commentedAt: new Date(MESSAGE_SENT_AT),
  });
};

test('wakes an Awaiting Owner item read through the single-issue GitHub response', async () => {
  await expect(decisionForStatus(AWAITING_OWNER_STATUS_NAME)).resolves.toEqual({
    kind: 'wake',
  });
});

test('wakes a Todo by human item read through the single-issue GitHub response', async () => {
  await expect(decisionForStatus(TODO_STATUS_NAME)).resolves.toEqual({
    kind: 'wake',
  });
});
