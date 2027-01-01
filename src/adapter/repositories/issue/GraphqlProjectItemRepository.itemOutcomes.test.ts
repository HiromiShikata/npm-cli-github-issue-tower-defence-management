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

import { GraphqlProjectItemRepository } from './GraphqlProjectItemRepository';
import { LocalStorageRepository } from '../LocalStorageRepository';

const PROJECT_ID = 'PVT_test_project';
const OTHER_PROJECT_ID = 'PVT_other_project';
const ITEM_ID = 'PVTI_1';

const mockJsonResponse = <T>(data: T) => ({
  json: jest.fn().mockResolvedValue(data),
});

const issueNode = {
  id: ITEM_ID,
  type: 'ISSUE',
  isArchived: false,
  project: { id: PROJECT_ID },
  fieldValues: { nodes: [] },
  content: {
    number: 7,
    title: 'Title 7',
    state: 'OPEN',
    url: 'https://github.com/client-org/client-app/issues/7',
    body: 'body text',
    createdAt: '2024-01-01T00:00:00Z',
    updatedAt: '2024-01-02T00:00:00Z',
    author: { login: 'octocat' },
    labels: { nodes: [] },
    assignees: { nodes: [] },
    repository: {
      nameWithOwner: 'client-org/client-app',
      isArchived: false,
    },
    comments: { totalCount: 0, nodes: [] },
  },
};

const readOutcomes = async (
  nodes: unknown[],
  ids: string[] = [ITEM_ID],
  projectId: string = PROJECT_ID,
) => {
  mockPost.mockReturnValueOnce(mockJsonResponse({ data: { nodes } }));
  const onRequest = jest.fn();
  const repository = new GraphqlProjectItemRepository(
    new LocalStorageRepository(),
    'dummy-token',
  );
  const outcomes = await repository.fetchProjectItemOutcomesByIds(
    projectId,
    ids,
    onRequest,
  );
  return { outcomes, onRequest };
};

describe('GraphqlProjectItemRepository.fetchProjectItemOutcomesByIds', () => {
  beforeEach(() => {
    mockPost.mockReset();
  });

  test.each([
    {
      name: 'a missing node is deleted',
      node: null,
      expected: 'deleted',
    },
    {
      name: 'an archived item is deleted',
      node: { ...issueNode, isArchived: true },
      expected: 'deleted',
    },
    {
      name: 'an item of another project is otherProject',
      node: { ...issueNode, project: { id: OTHER_PROJECT_ID } },
      expected: 'otherProject',
    },
    {
      name: 'a draft item is draft',
      node: { ...issueNode, type: 'DRAFT_ISSUE' },
      expected: 'draft',
    },
    {
      name: 'an item without repository content is unreadable',
      node: { ...issueNode, content: null },
      expected: 'unreadable',
    },
    {
      name: 'a normal item is issue',
      node: issueNode,
      expected: 'issue',
    },
  ])('$name', async ({ node, expected }) => {
    const { outcomes, onRequest } = await readOutcomes([node]);
    expect(outcomes.map((outcome) => outcome.outcome)).toEqual([expected]);
    expect(outcomes.map((outcome) => outcome.itemId)).toEqual([ITEM_ID]);
    expect(onRequest).toHaveBeenCalledTimes(1);
    expect(mockPost).toHaveBeenCalledTimes(1);
  });

  test('a normal item carries the issue URL and project item id', async () => {
    const { outcomes } = await readOutcomes([issueNode]);
    const [outcome] = outcomes;
    expect(outcome?.outcome).toBe('issue');
    if (outcome?.outcome !== 'issue') {
      throw new Error('expected an issue outcome');
    }
    expect({ id: outcome.item.id, url: outcome.item.url }).toEqual({
      id: ITEM_ID,
      url: issueNode.content.url,
    });
  });

  test('outcomes follow the order of the requested item ids', async () => {
    const { outcomes } = await readOutcomes(
      [{ ...issueNode, isArchived: true }, null],
      ['PVTI_a', 'PVTI_b'],
    );
    expect(outcomes).toEqual([
      { itemId: 'PVTI_a', outcome: 'deleted' },
      { itemId: 'PVTI_b', outcome: 'deleted' },
    ]);
  });

  test('an empty id list returns no outcomes and sends no request', async () => {
    const repository = new GraphqlProjectItemRepository(
      new LocalStorageRepository(),
      'dummy-token',
    );
    const onRequest = jest.fn();
    const outcomes = await repository.fetchProjectItemOutcomesByIds(
      PROJECT_ID,
      [],
      onRequest,
    );
    expect({ outcomes, requests: mockPost.mock.calls.length }).toEqual({
      outcomes: [],
      requests: 0,
    });
    expect(onRequest).not.toHaveBeenCalled();
  });

  test('a GraphQL error that is not a tolerated batch error rejects', async () => {
    mockPost.mockReturnValueOnce(
      mockJsonResponse({
        data: null,
        errors: [{ type: 'INTERNAL', message: 'boom' }],
      }),
    );
    const repository = new GraphqlProjectItemRepository(
      new LocalStorageRepository(),
      'dummy-token',
    );
    await expect(
      repository.fetchProjectItemOutcomesByIds(
        PROJECT_ID,
        [ITEM_ID],
        jest.fn(),
      ),
    ).rejects.toThrow('GitHub GraphQL errors');
  });
});
