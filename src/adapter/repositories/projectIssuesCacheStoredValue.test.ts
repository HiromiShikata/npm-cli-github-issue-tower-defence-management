import type { CachedProjectIssues } from './ProjectIssuesCacheRepository';
import { convertCachedProjectIssuesToStoredValue } from './projectIssuesCacheStoredValue';

type CachedIssue = CachedProjectIssues['issues'][number];

const project: CachedProjectIssues['project'] = {
  id: 'PVT_stored_value',
  url: 'https://github.com/users/example/projects/1',
  databaseId: 1,
  name: 'Stored value board',
  status: { name: 'Status', fieldId: 'status', statuses: [] },
  nextActionDate: null,
  nextActionHour: null,
  story: {
    name: 'Story',
    fieldId: 'story',
    databaseId: 2,
    stories: [
      {
        id: 'story-option',
        name: 'Story option',
        color: 'BLUE',
        description: 'desc',
      },
    ],
    workflowManagementStory: { id: 'workflow-story', name: 'Workflow story' },
  },
  remainingEstimationMinutes: null,
  dependedIssueUrlSeparatedByComma: null,
  completionDate50PercentConfidence: null,
  agent: null,
};

const buildIssue = (index: number): CachedIssue => ({
  nameWithOwner: 'example/repo',
  number: index,
  title: 'Stored issue',
  state: 'OPEN',
  status: 'Todo',
  story: null,
  nextActionDate: new Date('not a date'),
  nextActionHour: 9,
  estimationMinutes: 30,
  dependedIssueUrls: ['https://github.com/example/repo/issues/2'],
  completionDate50PercentConfidence: new Date('2027-01-02T00:00:00.000Z'),
  url: `https://github.com/example/repo/issues/${index}`,
  assignees: [],
  labels: ['story'],
  org: 'example',
  repo: 'repo',
  body: 'body',
  itemId: `item-${index}`,
  isPr: false,
  isInProgress: false,
  isClosed: false,
  createdAt: new Date('2027-01-01T00:00:00.000Z'),
  author: 'author',
  closingIssueReferenceUrls: [],
  plainCrossRepoIssueReferenceUrls: [],
  agent: null,
  stateReason: null,
});

const baseCached = (issues: CachedIssue[] = []): CachedProjectIssues => ({
  lastFetchedAt: '2027-01-01T00:00:00.000Z',
  lastFullFetchAt: '2027-01-01T00:00:00.000Z',
  project,
  issues,
  storyIssueUrlByOptionName: {},
  storyOptions: [],
  itemUpdatedAtByItemId: {},
});

type FieldOutcome = { present: false } | { present: true; value: unknown };

const convertLastFetchedAt = async (value: unknown): Promise<FieldOutcome> => {
  const result = await convertCachedProjectIssuesToStoredValue(
    baseCached(),
    undefined,
    { lastFetchedAt: value },
  );
  return 'lastFetchedAt' in result
    ? { present: true, value: result.lastFetchedAt }
    : { present: false };
};

describe('convertCachedProjectIssuesToStoredValue', () => {
  it('converts each stored field value the way JSON serialisation does', async () => {
    const cases: { name: string; value: unknown; expected: FieldOutcome }[] = [
      {
        name: 'valid Date becomes its ISO 8601 string',
        value: new Date('2027-01-02T03:04:05.000Z'),
        expected: { present: true, value: '2027-01-02T03:04:05.000Z' },
      },
      {
        name: 'invalid Date becomes null',
        value: new Date('not a date'),
        expected: { present: true, value: null },
      },
      {
        name: 'undefined makes the property absent',
        value: undefined,
        expected: { present: false },
      },
      {
        name: 'object property whose value is undefined is absent',
        value: { kept: 1, dropped: undefined },
        expected: { present: true, value: { kept: 1 } },
      },
      {
        name: 'toJSON result replaces the value',
        value: { toJSON: () => 'custom' },
        expected: { present: true, value: 'custom' },
      },
      {
        name: 'toJSON returning undefined makes the property absent',
        value: { toJSON: () => undefined },
        expected: { present: false },
      },
      {
        name: 'NaN becomes null',
        value: Number.NaN,
        expected: { present: true, value: null },
      },
      {
        name: 'Infinity becomes null',
        value: Number.POSITIVE_INFINITY,
        expected: { present: true, value: null },
      },
      {
        name: '-Infinity becomes null',
        value: Number.NEGATIVE_INFINITY,
        expected: { present: true, value: null },
      },
    ];

    for (const testCase of cases) {
      const actual = await convertLastFetchedAt(testCase.value);
      expect({ name: testCase.name, actual }).toStrictEqual({
        name: testCase.name,
        actual: testCase.expected,
      });
    }
  });

  it('matches the JSON round trip for a realistic cached board with nested Dates', async () => {
    const issues = Array.from({ length: 60 }, (_, index) => buildIssue(index));
    const input = baseCached(issues);

    const result = await convertCachedProjectIssuesToStoredValue(
      input,
      undefined,
      {},
    );

    expect(result).toStrictEqual(JSON.parse(JSON.stringify(input)));
  });
});
