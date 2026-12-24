const mockGet = jest.fn();
const mockPost = jest.fn();

jest.mock('ky', () => ({
  default: {
    post: mockPost,
    get: mockGet,
    put: jest.fn(),
    patch: jest.fn(),
    delete: jest.fn(),
    extend: jest.fn(),
    create: jest.fn(),
    stop: jest.fn(),
  },
  __esModule: true,
}));

import { GraphqlProjectRepository } from './GraphqlProjectRepository';
import { LocalStorageRepository } from './LocalStorageRepository';
import { Project } from '../../domain/entities/Project';

const mockJsonResponse = <T>(data: T) => ({
  json: jest.fn().mockResolvedValue(data),
});

const fetchProjectIdResponse = {
  data: {
    organization: null,
    user: { projectV2: { id: 'PVT_test', databaseId: 1 } },
  },
};

const updateStoryListResponse = {
  data: {
    updateProjectV2Field: {
      projectV2Field: {
        options: [
          { id: 'opt1', name: 'story1', color: 'GRAY', description: '' },
        ],
      },
    },
  },
};

const projectWithStory: Project = {
  id: 'PVT_test',
  url: 'https://github.com/users/test/projects/1',
  databaseId: 1,
  name: 'Test Project',
  status: { name: 'Status', fieldId: 'field_status', statuses: [] },
  nextActionDate: null,
  nextActionHour: null,
  story: {
    name: 'Story',
    fieldId: 'field_story',
    databaseId: 1,
    stories: [],
    workflowManagementStory: { id: 'opt_wm', name: 'workflow management' },
  },
  remainingEstimationMinutes: null,
  dependedIssueUrlSeparatedByComma: null,
  completionDate50PercentConfidence: null,
  agent: null,
};

describe('GraphqlProjectRepository token selection', () => {
  const localStorageRepository = new LocalStorageRepository();

  beforeEach(() => {
    mockPost.mockReset();
    mockGet.mockReset();
  });

  describe('Projects v2 reads always use the owner token', () => {
    it('uses the owner token for a project lookup', async () => {
      const repository = new GraphqlProjectRepository(
        localStorageRepository,
        'manager-token',
      );
      mockPost.mockReturnValueOnce(mockJsonResponse(fetchProjectIdResponse));

      await repository.fetchProjectId('owner', 1);

      expect(mockPost).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({
          headers: { Authorization: 'Bearer manager-token' },
        }),
      );
    });

    it('uses the owner token for a project node read', async () => {
      const repository = new GraphqlProjectRepository(
        localStorageRepository,
        'manager-token',
      );
      mockPost.mockReturnValueOnce(mockJsonResponse(fetchProjectIdResponse));
      mockPost.mockReturnValueOnce(
        mockJsonResponse({ data: { node: null } }),
      );

      await repository
        .getByUrl('https://github.com/users/test/projects/1')
        .catch(() => undefined);

      expect(mockPost.mock.calls.length).toBeGreaterThan(0);
      for (const [, options] of mockPost.mock.calls) {
        expect(options).toEqual(
          expect.objectContaining({
            headers: { Authorization: 'Bearer manager-token' },
          }),
        );
      }
    });
  });

  describe('mutation operations use the owner token', () => {
    it('uses the owner token for a mutation', async () => {
      const repository = new GraphqlProjectRepository(
        localStorageRepository,
        'manager-token',
      );
      mockPost.mockReturnValueOnce(mockJsonResponse(updateStoryListResponse));

      await repository.updateStoryList(projectWithStory, []);

      expect(mockPost).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({
          headers: { Authorization: 'Bearer manager-token' },
        }),
      );
    });
  });

  describe('a project node that cannot be found is not retried with another token', () => {
    beforeEach(() => {
      const error403 = Object.assign(new Error('403'), {
        response: { status: 403 },
      });
      mockGet.mockReturnValue({
        json: jest.fn().mockRejectedValue(error403),
      });
    });

    it('does not retry when the project node is null', async () => {
      const repository = new GraphqlProjectRepository(
        localStorageRepository,
        'manager-token',
      );

      mockPost.mockReturnValueOnce(mockJsonResponse(fetchProjectIdResponse));
      mockPost.mockReturnValueOnce(mockJsonResponse({ data: { node: null } }));

      await expect(
        repository.getByUrl('https://github.com/users/test/projects/1'),
      ).rejects.toThrow('Project not found for ID: PVT_test');

      expect(mockPost).toHaveBeenCalledTimes(2);
    });
  });
});
