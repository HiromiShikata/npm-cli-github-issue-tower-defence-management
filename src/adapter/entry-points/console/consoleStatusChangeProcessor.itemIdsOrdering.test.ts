import type { Issue } from '../../../domain/entities/Issue';
import {
  createConsoleStatusChangeProcessor,
  type ConsoleStatusChangeProcessorDeps,
  type ProjectItemReadOutcome,
} from './consoleStatusChangeProcessor';
import { createConsoleGithubRateLimitPause } from './consoleGithubRateLimitPause';

const issue = (itemId: string, status: string): Issue => ({
  nameWithOwner: 'acme/repo',
  number: 1,
  title: 'Issue',
  state: 'OPEN',
  status,
  story: null,
  nextActionDate: null,
  nextActionHour: null,
  estimationMinutes: null,
  dependedIssueUrls: [],
  completionDate50PercentConfidence: null,
  url: 'https://github.com/acme/repo/issues/1',
  assignees: [],
  labels: [],
  org: 'acme',
  repo: 'repo',
  body: '',
  itemId,
  isPr: false,
  isInProgress: false,
  isClosed: false,
  createdAt: new Date(0),
  author: 'author',
  closingIssueReferenceUrls: [],
  plainCrossRepoIssueReferenceUrls: [],
  agent: null,
  stateReason: null,
});

type ItemDeps = {
  resolvePjcodeOfProjectId: (projectId: string) => Promise<string | null>;
  readProjectItems: (
    pjcode: string,
    projectId: string,
    itemIds: string[],
    onRequest: () => void,
  ) => Promise<ProjectItemReadOutcome[]>;
  writeProjectItem: (
    pjcode: string,
    itemId: string,
    issue: Issue | null,
  ) => Promise<void>;
};

type ItemProcessorDeps = ConsoleStatusChangeProcessorDeps & ItemDeps;

const createDeps = (
  overrides: Partial<ItemProcessorDeps> = {},
): ItemProcessorDeps => ({
  resolvePjcodeOfUrl: jest.fn(async () => 'acme'),
  readIssue: jest.fn(async () => issue('PVTI_1', 'Todo by human')),
  writeIssue: jest.fn(async () => undefined),
  rewriteLists: jest.fn(async () => 'wrote' as const),
  rateLimitPause: createConsoleGithubRateLimitPause(() => 1_000),
  log: jest.fn(),
  now: () => 1_000,
  resolvePjcodeOfProjectId: jest.fn(async (projectId: string) =>
    projectId === 'PVT_1' ? 'acme' : null,
  ),
  readProjectItems: jest.fn(
    async (): Promise<ProjectItemReadOutcome[]> => [
      {
        itemId: 'PVTI_1',
        outcome: 'issue',
        issue: issue('PVTI_1', 'Todo by human'),
      },
    ],
  ),
  writeProjectItem: jest.fn(async () => undefined),
  ...overrides,
});

const flushMicrotasks = async (): Promise<void> => {
  for (let i = 0; i < 20; i++) {
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  }
};

type PendingRead = {
  resolve: (outcomes: ProjectItemReadOutcome[]) => void;
};

describe('createConsoleStatusChangeProcessor submitItems ordering and batch failure', () => {
  it('ends with the newer status when an older overlapping read resolves last', async () => {
    const reads: PendingRead[] = [];
    const readProjectItems = jest.fn(
      () =>
        new Promise<ProjectItemReadOutcome[]>((resolve) => {
          reads.push({ resolve });
        }),
    );
    const writes: Array<{ itemId: string; status: string | null }> = [];
    const writeProjectItem = jest.fn(
      async (_pjcode: string, itemId: string, written: Issue | null) => {
        writes.push({ itemId, status: written?.status ?? null });
      },
    );
    const deps = createDeps({ readProjectItems, writeProjectItem });
    const processor = createConsoleStatusChangeProcessor(deps);

    const answered = new Set<number>();
    const answerRead = async (index: number, status: string) => {
      reads[index]?.resolve([
        {
          itemId: 'PVTI_1',
          outcome: 'issue',
          issue: issue('PVTI_1', status),
        },
      ]);
      answered.add(index);
      await flushMicrotasks();
    };

    const older = processor.submitItems(
      { projectId: 'PVT_1', itemIds: ['PVTI_1'] },
      'api',
    );
    const newer = processor.submitItems(
      { projectId: 'PVT_1', itemIds: ['PVTI_1'] },
      'api',
    );
    await flushMicrotasks();

    // The newer read answers first when it was already requested; the older read answers last.
    if (reads.length === 2) await answerRead(1, 'Done');
    await answerRead(0, 'Todo by human');
    if (reads.length === 2 && !answered.has(1)) await answerRead(1, 'Done');

    const results = await Promise.all([older, newer]);

    expect(writes[writes.length - 1]?.status).toBe('Done');
    expect(results).toEqual([true, true]);
  });

  it('writes the other item, rewrites the lists once, and reports failure when one item write rejects', async () => {
    const writtenItemIds: string[] = [];
    const writeProjectItem = jest.fn(
      async (_pjcode: string, itemId: string, _issue: Issue | null) => {
        writtenItemIds.push(itemId);
        if (itemId === 'PVTI_1') throw new Error('github write failed');
      },
    );
    const readProjectItems = jest.fn(
      async (): Promise<ProjectItemReadOutcome[]> => [
        {
          itemId: 'PVTI_1',
          outcome: 'issue',
          issue: issue('PVTI_1', 'Done'),
        },
        {
          itemId: 'PVTI_2',
          outcome: 'issue',
          issue: issue('PVTI_2', 'Done'),
        },
      ],
    );
    const deps = createDeps({ readProjectItems, writeProjectItem });

    const result = await createConsoleStatusChangeProcessor(deps).submitItems(
      { projectId: 'PVT_1', itemIds: ['PVTI_1', 'PVTI_2'] },
      'api',
    );

    expect(writtenItemIds).toEqual(['PVTI_1', 'PVTI_2']);
    expect(deps.rewriteLists).toHaveBeenCalledTimes(1);
    expect(result).toBe(false);
  });
});
