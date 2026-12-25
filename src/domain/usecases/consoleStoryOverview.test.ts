import type { Issue } from '../entities/Issue';
import {
  countOpenItemsByStoryOptionId,
  defaultTaskNameWithOwnerOf,
  storyViewUrlOf,
} from './consoleStoryOverview';

const makeIssue = (overrides: Partial<Issue>): Issue => ({
  nameWithOwner: 'demo/repository',
  number: 1,
  title: 'Issue',
  state: 'OPEN',
  status: null,
  story: null,
  storyOptionId: null,
  nextActionDate: null,
  nextActionHour: null,
  estimationMinutes: null,
  dependedIssueUrls: [],
  completionDate50PercentConfidence: null,
  url: 'https://github.com/demo/repository/issues/1',
  assignees: [],
  labels: [],
  org: 'demo',
  repo: 'repository',
  body: '',
  itemId: 'item-1',
  isPr: false,
  isInProgress: false,
  isClosed: false,
  createdAt: new Date('2026-01-01T00:00:00.000Z'),
  author: 'author',
  closingIssueReferenceUrls: [],
  plainCrossRepoIssueReferenceUrls: [],
  agent: null,
  stateReason: null,
  ...overrides,
});

describe('countOpenItemsByStoryOptionId', () => {
  it.each([
    {
      name: 'counts open issues by story option and excludes closed issues',
      issues: [
        makeIssue({ storyOptionId: 'story-a', isClosed: false }),
        makeIssue({ storyOptionId: 'story-a', isClosed: true }),
        makeIssue({ storyOptionId: 'story-a', isClosed: false }),
        makeIssue({ storyOptionId: 'story-b', isClosed: false }),
      ],
      expected: new Map([
        ['story-a', 2],
        ['story-b', 1],
      ]),
    },
    {
      name: 'ignores issues without a story option',
      issues: [makeIssue({ storyOptionId: null })],
      expected: new Map(),
    },
  ])('$name', ({ issues, expected }) => {
    expect(countOpenItemsByStoryOptionId(issues)).toEqual(expected);
  });
});

describe('storyViewUrlOf', () => {
  it.each([
    {
      urlOfStoryView: null,
      storyName: 'Story Alpha',
      expected: null,
    },
    {
      urlOfStoryView: 'https://github.com/orgs/demo/projects/1/views/1',
      storyName: 'Story #1 & More',
      expected:
        'https://github.com/orgs/demo/projects/1/views/1?sliceBy%5Bvalue%5D=Story%20%231%20%26%20More',
    },
  ])(
    'returns $expected for a $urlOfStoryView base URL and $storyName story',
    ({ urlOfStoryView, storyName, expected }) => {
      expect(storyViewUrlOf(urlOfStoryView, storyName)).toBe(expected);
    },
  );
});

describe('defaultTaskNameWithOwnerOf', () => {
  it.each([
    {
      configured: 'configured/repository',
      issues: [makeIssue({ nameWithOwner: 'issue/repository' })],
      expected: 'configured/repository',
    },
    {
      configured: null,
      issues: [
        makeIssue({ nameWithOwner: '' }),
        makeIssue({ nameWithOwner: 'issue/repository' }),
      ],
      expected: 'issue/repository',
    },
    {
      configured: null,
      issues: [makeIssue({ nameWithOwner: '' })],
      expected: null,
    },
  ])('returns $expected', ({ configured, issues, expected }) => {
    expect(defaultTaskNameWithOwnerOf(configured, issues)).toBe(expected);
  });
});
