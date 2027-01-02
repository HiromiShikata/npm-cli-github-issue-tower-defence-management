import type { Issue } from '../../../domain/entities/Issue';
import {
  createConsoleStatusChangeProcessor,
  type ConsoleStatusChangeProcessorDeps,
} from './consoleStatusChangeProcessor';
import { createConsoleGithubRateLimitPause } from './consoleGithubRateLimitPause';

const issue = (itemId: string): Issue => ({
  nameWithOwner: 'acme/repo',
  number: 1,
  title: 'Issue',
  state: 'OPEN',
  status: 'Todo by human',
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

type ItemReadOutcome =
  | { itemId: string; outcome: 'issue'; issue: Issue }
  | { itemId: string; outcome: 'deleted' }
  | { itemId: string; outcome: 'draft' }
  | { itemId: string; outcome: 'otherProject' };

type ItemDeps = {
  resolvePjcodeOfProjectId: (projectId: string) => Promise<string | null>;
  readProjectItems: (
    pjcode: string,
    projectId: string,
    itemIds: string[],
    onRequest: () => void,
  ) => Promise<ItemReadOutcome[]>;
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
  readIssue: jest.fn(async () => issue('PVTI_1')),
  writeIssue: jest.fn(async () => undefined),
  rewriteLists: jest.fn(async () => 'wrote' as const),
  rateLimitPause: createConsoleGithubRateLimitPause(() => 1_000),
  log: jest.fn(),
  now: () => 1_000,
  resolvePjcodeOfProjectId: jest.fn(async (projectId: string) =>
    projectId === 'PVT_1' ? 'acme' : null,
  ),
  readProjectItems: jest.fn(async (): Promise<ItemReadOutcome[]> => [
    { itemId: 'PVTI_1', outcome: 'issue', issue: issue('PVTI_1') },
  ]),
  writeProjectItem: jest.fn(async () => undefined),
  ...overrides,
});

describe('createConsoleStatusChangeProcessor submitItems', () => {
  it('logs and leaves the lists unchanged when the projectId is not configured', async () => {
    const deps = createDeps({
      resolvePjcodeOfProjectId: jest.fn(async () => null),
    });
    await createConsoleStatusChangeProcessor(deps).submitItems(
      { projectId: 'PVT_unknown', itemIds: ['PVTI_1'] },
      'api',
    );
    expect(deps.readProjectItems).not.toHaveBeenCalled();
    expect(deps.writeProjectItem).not.toHaveBeenCalled();
    expect(deps.rewriteLists).not.toHaveBeenCalled();
    expect(deps.log).toHaveBeenCalledWith(
      expect.stringContaining('PVT_unknown'),
    );
  });

  it('reads the project once with its own pjcode, writes the item and rewrites the lists once', async () => {
    const deps = createDeps();
    await createConsoleStatusChangeProcessor(deps).submitItems(
      { projectId: 'PVT_1', itemIds: ['PVTI_1'] },
      'api',
    );
    expect(deps.readProjectItems).toHaveBeenCalledTimes(1);
    expect(deps.readProjectItems).toHaveBeenCalledWith(
      'acme',
      'PVT_1',
      ['PVTI_1'],
      expect.any(Function),
    );
    expect(deps.writeProjectItem).toHaveBeenCalledTimes(1);
    expect(deps.writeProjectItem).toHaveBeenCalledWith(
      'acme',
      'PVTI_1',
      expect.objectContaining({ itemId: 'PVTI_1' }),
    );
    expect(deps.rewriteLists).toHaveBeenCalledTimes(1);
    expect(deps.rewriteLists).toHaveBeenCalledWith('acme');
  });

  it('removes a deleted item from the list and rewrites the lists once', async () => {
    const deps = createDeps({
      readProjectItems: jest.fn(async (): Promise<ItemReadOutcome[]> => [
        { itemId: 'PVTI_1', outcome: 'deleted' },
      ]),
    });
    await createConsoleStatusChangeProcessor(deps).submitItems(
      { projectId: 'PVT_1', itemIds: ['PVTI_1'] },
      'api',
    );
    expect(deps.writeProjectItem).toHaveBeenCalledWith('acme', 'PVTI_1', null);
    expect(deps.rewriteLists).toHaveBeenCalledTimes(1);
  });

  it('logs a draft item and an item of another project without changing the list', async () => {
    const cases: Array<{
      name: string;
      outcome: 'draft' | 'otherProject';
    }> = [
      { name: 'draft item', outcome: 'draft' },
      { name: 'item of another project', outcome: 'otherProject' },
    ];
    for (const testCase of cases) {
      const deps = createDeps({
        readProjectItems: jest.fn(async (): Promise<ItemReadOutcome[]> => [
          { itemId: 'PVTI_1', outcome: testCase.outcome },
        ]),
      });
      await createConsoleStatusChangeProcessor(deps).submitItems(
        { projectId: 'PVT_1', itemIds: ['PVTI_1'] },
        'api',
      );
      expect({
        name: testCase.name,
        written: jest.mocked(deps.writeProjectItem).mock.calls.length,
        logged: jest
          .mocked(deps.log)
          .mock.calls.some(
            (call: unknown[]) =>
              typeof call[0] === 'string' && call[0].includes('PVTI_1'),
          ),
      }).toEqual({ name: testCase.name, written: 0, logged: true });
    }
  });

  it('writes only the issue item when a draft item is in the same request', async () => {
    const deps = createDeps({
      readProjectItems: jest.fn(async (): Promise<ItemReadOutcome[]> => [
        { itemId: 'PVTI_2', outcome: 'draft' },
        { itemId: 'PVTI_1', outcome: 'issue', issue: issue('PVTI_1') },
      ]),
    });
    await createConsoleStatusChangeProcessor(deps).submitItems(
      { projectId: 'PVT_1', itemIds: ['PVTI_1', 'PVTI_2'] },
      'api',
    );
    expect(deps.writeProjectItem).toHaveBeenCalledTimes(1);
    expect(deps.writeProjectItem).toHaveBeenCalledWith(
      'acme',
      'PVTI_1',
      expect.objectContaining({ itemId: 'PVTI_1' }),
    );
  });

  it('logs without the token, does not rewrite the lists, and resolves false when the GitHub read fails', async () => {
    const deps = createDeps({
      readProjectItems: jest.fn(async () => {
        throw new Error('token=secret read failed');
      }),
    });
    await expect(
      createConsoleStatusChangeProcessor(deps).submitItems(
        { projectId: 'PVT_1', itemIds: ['PVTI_1'] },
        'watch',
      ),
    ).resolves.toBe(false);
    expect(deps.writeProjectItem).not.toHaveBeenCalled();
    expect(deps.rewriteLists).not.toHaveBeenCalled();
    expect(deps.log).toHaveBeenCalledWith(
      expect.not.stringContaining('secret'),
    );
  });
});

describe('createConsoleStatusChangeProcessor submitItems failure branches', () => {
  it('logs and resolves false without reading when the item dependencies are not configured', async () => {
    const deps = createDeps();
    const processor = createConsoleStatusChangeProcessor({
      ...deps,
      resolvePjcodeOfProjectId: undefined,
      readProjectItems: undefined,
      writeProjectItem: undefined,
    });
    await expect(
      processor.submitItems({ projectId: 'PVT_1', itemIds: ['PVTI_1'] }, 'api'),
    ).resolves.toBe(false);
    expect(deps.rewriteLists).not.toHaveBeenCalled();
    expect(deps.log).toHaveBeenCalledWith(
      expect.stringContaining(
        'item deps are not configured for projectId PVT_1',
      ),
    );
  });

  it('logs the lookup failure without throwing, does not read or rewrite the lists, and resolves false', async () => {
    const deps = createDeps({
      resolvePjcodeOfProjectId: jest.fn(async () => {
        throw new Error('token=secret lookup failed');
      }),
    });
    await expect(
      createConsoleStatusChangeProcessor(deps).submitItems(
        { projectId: 'PVT_1', itemIds: ['PVTI_1'] },
        'api',
      ),
    ).resolves.toBe(false);
    expect(deps.readProjectItems).not.toHaveBeenCalled();
    expect(deps.rewriteLists).not.toHaveBeenCalled();
    expect(deps.log).toHaveBeenCalledWith(
      expect.stringContaining(
        'status change dropped: project lookup failed projectId=PVT_1 trigger=api token=[redacted] lookup failed',
      ),
    );
    expect(deps.log).not.toHaveBeenCalledWith(
      expect.stringContaining('secret'),
    );
  });

  it('redacts the token from a failed item write, still rewrites the lists once, and resolves false', async () => {
    const deps = createDeps({
      readProjectItems: jest.fn(async (): Promise<ItemReadOutcome[]> => [
        { itemId: 'PVTI_1', outcome: 'issue', issue: issue('PVTI_1') },
        { itemId: 'PVTI_2', outcome: 'issue', issue: issue('PVTI_2') },
      ]),
      writeProjectItem: jest.fn(async (_pjcode: string, itemId: string) => {
        if (itemId === 'PVTI_1') throw new Error('token=secret write failed');
      }),
    });
    await expect(
      createConsoleStatusChangeProcessor(deps).submitItems(
        { projectId: 'PVT_1', itemIds: ['PVTI_1', 'PVTI_2'] },
        'api',
      ),
    ).resolves.toBe(false);
    expect(deps.writeProjectItem).toHaveBeenCalledTimes(2);
    expect(deps.rewriteLists).toHaveBeenCalledTimes(1);
    expect(deps.log).toHaveBeenCalledWith(
      expect.stringContaining(
        'item write failed token=[redacted] write failed',
      ),
    );
    expect(deps.log).not.toHaveBeenCalledWith(
      expect.stringContaining('secret'),
    );
  });

  it('redacts the token from a failed GitHub read in the log', async () => {
    const deps = createDeps({
      readProjectItems: jest.fn(async () => {
        throw new Error('token=secret read failed');
      }),
    });
    await createConsoleStatusChangeProcessor(deps).submitItems(
      { projectId: 'PVT_1', itemIds: ['PVTI_1'] },
      'watch',
    );
    expect(deps.log).toHaveBeenCalledWith(
      expect.stringContaining('failed token=[redacted] read failed'),
    );
  });
});
