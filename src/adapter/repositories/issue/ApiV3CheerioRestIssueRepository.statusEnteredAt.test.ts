import { mock } from 'jest-mock-extended';
import type { Comment } from '../../../domain/entities/Comment';
import type { Issue } from '../../../domain/entities/Issue';
import type { FieldOption, Project } from '../../../domain/entities/Project';
import type { ProjectFieldWriteOutcome } from '../../../domain/entities/ProjectFieldWriteOutcome';
import { agentCommentWakeDecisionOf } from '../../../domain/usecases/issueAgentCommentWakeDecision';
import type { DateRepository } from '../../../domain/usecases/adapter-interfaces/DateRepository';
import type { ProjectRepository } from '../../../domain/usecases/adapter-interfaces/ProjectRepository';
import type { LocalStorageCacheRepository } from '../LocalStorageCacheRepository';
import type { LocalStorageRepository } from '../LocalStorageRepository';
import type { ApiV3IssueRepository } from './ApiV3IssueRepository';
import type { GraphqlProjectItemRepository } from './GraphqlProjectItemRepository';
import type { RestIssueRepository } from './RestIssueRepository';
import { ApiV3CheerioRestIssueRepository } from './ApiV3CheerioRestIssueRepository';

const AWAITING_OWNER: FieldOption = {
  id: 'awaiting-owner-id',
  name: 'Awaiting Owner',
  color: 'BLUE',
  description: '',
};
const AWAITING_WORKSPACE: FieldOption = {
  id: 'awaiting-workspace-id',
  name: 'Awaiting Workspace',
  color: 'GRAY',
  description: '',
};
const PREPARATION: FieldOption = {
  id: 'preparation-id',
  name: 'Preparation',
  color: 'YELLOW',
  description: '',
};
const TDPM_BOT = 'tdpm-bot';
const isTrustedAuthor = (author: string): boolean => author === TDPM_BOT;

const PREVIOUS_STATUS_ENTERED_AT = new Date('2026-12-28T06:00:00.000Z');
const WRITE_TIME = new Date('2026-12-28T06:35:32.000Z');

const projectWith = (statuses: FieldOption[]): Project => ({
  id: 'project-id',
  url: 'https://github.com/orgs/o/projects/1',
  databaseId: 1,
  name: 'Test Project',
  status: { name: 'Status', fieldId: 'status-field-id', statuses },
  nextActionDate: null,
  nextActionHour: null,
  story: null,
  remainingEstimationMinutes: null,
  dependedIssueUrlSeparatedByComma: null,
  completionDate50PercentConfidence: null,
  agent: null,
});

const issueWith = (status: string | null): Issue => ({
  nameWithOwner: 'o/r',
  number: 39051,
  title: 'task',
  state: 'OPEN',
  status,
  story: null,
  nextActionDate: null,
  nextActionHour: null,
  estimationMinutes: null,
  dependedIssueUrls: [],
  completionDate50PercentConfidence: null,
  url: 'https://github.com/o/r/issues/39051',
  assignees: [],
  labels: [],
  org: 'o',
  repo: 'r',
  body: '',
  itemId: 'item-1',
  isPr: false,
  isInProgress: false,
  isClosed: false,
  createdAt: new Date('2026-12-01T00:00:00.000Z'),
  author: 'HiromiShikata',
  closingIssueReferenceUrls: [],
  plainCrossRepoIssueReferenceUrls: [],
  agent: 'developer',
  stateReason: null,
  statusEnteredAt: PREVIOUS_STATUS_ENTERED_AT,
});

const createRepository = () => {
  const graphqlProjectItemRepository = mock<GraphqlProjectItemRepository>();
  const localStorageCacheRepository = mock<LocalStorageCacheRepository>();
  localStorageCacheRepository.withLock.mockImplementation((_key, fn) => fn());
  const dateRepository = mock<DateRepository>();
  dateRepository.now.mockResolvedValue(WRITE_TIME);
  const repository = new ApiV3CheerioRestIssueRepository(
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
  return {
    repository,
    graphqlProjectItemRepository,
    localStorageCacheRepository,
  };
};

// Reads the status and statusEnteredAt of the issue record written back to the
// project issue cache. A Date written in this run stays a Date; one carried
// over from the seed is an ISO string, so both are normalised to Date.
const writtenIssueOf = (
  value: unknown,
): { status: string | null; statusEnteredAt: Date | null } => {
  const issues: unknown =
    typeof value === 'object' && value !== null && 'issues' in value
      ? value.issues
      : undefined;
  const first: unknown = Array.isArray(issues) ? issues[0] : undefined;
  if (typeof first !== 'object' || first === null) {
    throw new Error('updateStatus did not write the issue back to the cache');
  }
  const status =
    'status' in first && typeof first.status === 'string' ? first.status : null;
  const statusEnteredAt =
    'statusEnteredAt' in first &&
    (typeof first.statusEnteredAt === 'string' ||
      first.statusEnteredAt instanceof Date)
      ? new Date(first.statusEnteredAt)
      : null;
  return { status, statusEnteredAt };
};

// Seeds the on-disk project issue cache with one issue, runs updateStatus, and
// returns the issue record written back to that cache.
const writeStatusAndReadCachedIssue = async (params: {
  outcome: ProjectFieldWriteOutcome;
  currentStatus: string | null;
  targetStatus: FieldOption;
  cacheRefusedWrite?: boolean;
}): Promise<{ result: unknown; cachedIssue: Issue }> => {
  const {
    repository,
    graphqlProjectItemRepository,
    localStorageCacheRepository,
  } = createRepository();
  const project = projectWith([
    AWAITING_OWNER,
    AWAITING_WORKSPACE,
    PREPARATION,
  ]);
  const issue = issueWith(params.currentStatus);
  graphqlProjectItemRepository.updateProjectField.mockResolvedValue(
    params.outcome,
  );
  // The cache holds the serialized form, so the seed goes through JSON as the
  // on-disk record does; Dates in it become ISO strings.
  const seeded: unknown = JSON.parse(
    JSON.stringify({
      lastFetchedAt: '2026-12-28T06:00:00.000Z',
      lastFullFetchAt: '2026-12-28T00:00:00.000Z',
      project,
      issues: [issue],
    }),
  );
  localStorageCacheRepository.getSingle.mockResolvedValue(seeded);
  localStorageCacheRepository.setSingle.mockResolvedValue();
  const result = await repository.updateStatus(
    project,
    issue,
    params.targetStatus.id,
    params.cacheRefusedWrite,
  );
  const written = writtenIssueOf(
    localStorageCacheRepository.setSingle.mock.calls.at(-1)?.[1],
  );
  const cachedIssue: Issue = {
    ...issueWith(written.status),
    statusEnteredAt: written.statusEnteredAt,
  };
  return { result, cachedIssue };
};

const agentCommentAt = (createdAt: Date): Comment => ({
  author: TDPM_BOT,
  content: 'From: :robot: developer\n\nreport',
  createdAt,
  updatedAt: createdAt,
});

describe('ApiV3CheerioRestIssueRepository.updateStatus statusEnteredAt', () => {
  it.each([
    {
      name: 'applied write into a different Status enters it at the write time',
      outcome: 'applied' as const,
      currentStatus: 'Preparation',
      target: AWAITING_OWNER,
      cacheRefusedWrite: undefined,
      expectedEnteredAt: WRITE_TIME,
      expectedResult: undefined,
    },
    {
      name: 'overwritten write into a different Status still moves the time to the write time',
      outcome: 'overwrittenByAnotherWriter' as const,
      currentStatus: 'Preparation',
      target: AWAITING_OWNER,
      cacheRefusedWrite: undefined,
      expectedEnteredAt: WRITE_TIME,
      expectedResult: undefined,
    },
    {
      name: 'skipped write does not move the time',
      outcome: 'skipped' as const,
      currentStatus: 'Preparation',
      target: AWAITING_OWNER,
      cacheRefusedWrite: undefined,
      expectedEnteredAt: PREVIOUS_STATUS_ENTERED_AT,
      expectedResult: 'skipped',
    },
    {
      name: 'applied write of the Status already held does not enter it again',
      outcome: 'applied' as const,
      currentStatus: 'Awaiting Owner',
      target: AWAITING_OWNER,
      cacheRefusedWrite: undefined,
      expectedEnteredAt: PREVIOUS_STATUS_ENTERED_AT,
      expectedResult: undefined,
    },
  ])(
    '$name',
    async ({
      outcome,
      currentStatus,
      target,
      cacheRefusedWrite,
      expectedEnteredAt,
      expectedResult,
    }) => {
      const { result, cachedIssue } = await writeStatusAndReadCachedIssue({
        outcome,
        currentStatus,
        targetStatus: target,
        cacheRefusedWrite,
      });
      expect(result).toBe(expectedResult);
      expect(cachedIssue.statusEnteredAt).toEqual(expectedEnteredAt);
    },
  );

  it('keeps an agent comment posted before the Awaiting Owner write from waking the issue', async () => {
    const { cachedIssue } = await writeStatusAndReadCachedIssue({
      outcome: 'applied',
      currentStatus: 'Preparation',
      targetStatus: AWAITING_OWNER,
    });
    const commentBeforeStatusWrite = agentCommentAt(
      new Date('2026-12-28T06:33:31.000Z'),
    );
    const decision = agentCommentWakeDecisionOf({
      issue: { ...cachedIssue, status: AWAITING_OWNER.name },
      targetStatusNames: ['Todo', AWAITING_OWNER.name],
      comments: [commentBeforeStatusWrite],
      isTrustedAuthor,
    });
    expect(decision).toEqual({
      kind: 'skip',
      reason: 'noAgentCommentAfterOwnerAction',
    });
  });

  it('wakes the issue for an agent comment posted after the Awaiting Owner write', async () => {
    const { cachedIssue } = await writeStatusAndReadCachedIssue({
      outcome: 'applied',
      currentStatus: 'Preparation',
      targetStatus: AWAITING_OWNER,
    });
    const commentAfterStatusWrite = agentCommentAt(
      new Date('2026-12-28T06:37:00.000Z'),
    );
    const decision = agentCommentWakeDecisionOf({
      issue: { ...cachedIssue, status: AWAITING_OWNER.name },
      targetStatusNames: ['Todo', AWAITING_OWNER.name],
      comments: [commentAfterStatusWrite],
      isTrustedAuthor,
    });
    expect(decision).toEqual({
      kind: 'wake',
      triggeringComment: commentAfterStatusWrite,
    });
  });
});
