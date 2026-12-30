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
import type { Comment } from '../../../domain/entities/Comment';
import type { ProjectRepository } from '../../../domain/usecases/adapter-interfaces/ProjectRepository';
import type { DateRepository } from '../../../domain/usecases/adapter-interfaces/DateRepository';
import { AWAITING_OWNER_STATUS_NAME } from '../../../domain/entities/WorkflowStatus';
import { agentCommentWakeDecisionOf } from '../../../domain/usecases/issueAgentCommentWakeDecision';
import type { LocalStorageCacheRepository } from '../LocalStorageCacheRepository';
import type { ApiV3IssueRepository } from './ApiV3IssueRepository';
import { GraphqlProjectItemRepository } from './GraphqlProjectItemRepository';
import type { RestIssueRepository } from './RestIssueRepository';
import { ApiV3CheerioRestIssueRepository } from './ApiV3CheerioRestIssueRepository';
import { LocalStorageRepository } from '../LocalStorageRepository';

const ISSUE_URL = 'https://github.com/o/r/issues/7';
const STATUS_ENTERED_AT_ISO = '2026-12-29T09:00:00Z';
const TRUSTED_BOT = 'tdpm-bot';
const isTrustedAuthor = (author: string): boolean => author === TRUSTED_BOT;

const mockJsonResponse = <T>(data: T) => ({
  json: jest.fn().mockResolvedValue(data),
});

const singleIssueResponse = () => ({
  data: {
    repository: {
      issue: {
        number: 7,
        title: 'Task',
        state: 'OPEN',
        stateReason: null,
        url: ISSUE_URL,
        body: '',
        createdAt: '2026-12-01T00:00:00Z',
        updatedAt: '2026-12-29T09:00:00Z',
        author: { login: 'HiromiShikata' },
        labels: { nodes: [] },
        assignees: { nodes: [] },
        repository: { nameWithOwner: 'o/r', isArchived: false },
        projectItems: {
          nodes: [
            {
              id: 'item-7',
              isArchived: false,
              project: { id: 'project-id' },
              fieldValues: {
                nodes: [
                  {
                    name: AWAITING_OWNER_STATUS_NAME,
                    optionId: 'awaiting-owner-id',
                    updatedAt: STATUS_ENTERED_AT_ISO,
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

const selectionBlocksOf = (query: string, typeName: string): string[] => {
  const marker = `... on ${typeName} {`;
  const blocks: string[] = [];
  let from = query.indexOf(marker);
  while (from !== -1) {
    const open = from + marker.length - 1;
    let depth = 0;
    let close = open;
    for (let i = open; i < query.length; i++) {
      if (query[i] === '{') depth++;
      if (query[i] === '}') {
        depth--;
        if (depth === 0) {
          close = i;
          break;
        }
      }
    }
    blocks.push(query.slice(from, close + 1));
    from = query.indexOf(marker, close + 1);
  }
  return blocks;
};

const queryOfFirstGraphqlRequest = (): string => {
  const firstCall: unknown = mockPost.mock.calls[0];
  if (!Array.isArray(firstCall)) {
    throw new Error('the GraphQL endpoint was not called');
  }
  const request: unknown = firstCall[1];
  if (typeof request !== 'object' || request === null || !('json' in request)) {
    throw new Error('the GraphQL request has no JSON body');
  }
  const body: unknown = request.json;
  if (
    typeof body !== 'object' ||
    body === null ||
    !('query' in body) ||
    typeof body.query !== 'string'
  ) {
    throw new Error('the GraphQL JSON body has no query text');
  }
  return body.query;
};

const createRepository = () => {
  const graphqlProjectItemRepository = new GraphqlProjectItemRepository(
    new LocalStorageRepository(),
    'dummy-token',
  );
  const localStorageCacheRepository = mock<LocalStorageCacheRepository>();
  localStorageCacheRepository.withLock.mockImplementation((_key, fn) => fn());
  const dateRepository = mock<DateRepository>();
  return new ApiV3CheerioRestIssueRepository(
    mock<ApiV3IssueRepository>(),
    mock<RestIssueRepository>(),
    graphqlProjectItemRepository,
    localStorageCacheRepository,
    mock<ProjectRepository>(),
    dateRepository,
    mock<LocalStorageRepository>(),
    'dummy',
    jest.fn().mockResolvedValue(undefined),
  );
};

const agentComment = (createdAt: string): Comment => ({
  id: `comment-${createdAt}`,
  author: TRUSTED_BOT,
  content: 'From: :robot: developer (example-model)\n\nNew facts.',
  createdAt: new Date(createdAt),
  updatedAt: new Date(createdAt),
});

describe('single-issue read feeding the agent comment wake decision', () => {
  beforeEach(() => {
    mockPost.mockReset();
  });

  it('requests updatedAt on the Status value of the single-issue read', async () => {
    mockPost.mockReturnValueOnce(mockJsonResponse(singleIssueResponse()));
    const repository = createRepository();

    await repository.getIssueByUrl(ISSUE_URL, { bypassCache: true });

    const blocks = selectionBlocksOf(
      queryOfFirstGraphqlRequest(),
      'ProjectV2ItemFieldSingleSelectValue',
    );
    expect(blocks.length).toBeGreaterThan(0);
    for (const block of blocks) {
      expect(block).toMatch(/\bupdatedAt\b/);
    }
  });

  it('wakes on an agent comment after the Status entry time and not on one before it', async () => {
    const cases: {
      commentCreatedAt: string;
      expectedKind: 'wake' | 'skip';
    }[] = [
      { commentCreatedAt: '2026-12-29T09:05:00Z', expectedKind: 'wake' },
      { commentCreatedAt: '2026-12-29T08:55:00Z', expectedKind: 'skip' },
    ];

    for (const testCase of cases) {
      mockPost.mockReset();
      mockPost.mockReturnValueOnce(mockJsonResponse(singleIssueResponse()));
      const repository = createRepository();

      const issue = await repository.getIssueByUrl(ISSUE_URL, {
        bypassCache: true,
      });
      expect(issue).not.toBeNull();
      if (issue === null) return;
      expect(issue.statusEnteredAt).toEqual(new Date(STATUS_ENTERED_AT_ISO));

      const decision = agentCommentWakeDecisionOf({
        issue,
        targetStatusNames: [AWAITING_OWNER_STATUS_NAME],
        comments: [agentComment(testCase.commentCreatedAt)],
        isTrustedAuthor,
      });

      expect(decision.kind).toBe(testCase.expectedKind);
      if (decision.kind === 'skip') {
        expect(decision.reason).toBe('noAgentCommentAfterOwnerAction');
      }
    }
  });
});
