import { selectBackfillIssueUrls } from './selectBackfillIssueUrls';

const issueUrl = (issueNumber: number): string =>
  `https://github.com/example-owner/example-repo/issues/${issueNumber}`;

const issueA = {
  url: issueUrl(1),
  createdAt: '2026-01-09T23:59:59Z',
  updatedAt: '2026-01-09T23:59:59Z',
};
const issueB = {
  url: issueUrl(2),
  createdAt: '2026-01-10T00:00:00Z',
  updatedAt: '2026-01-10T00:00:00Z',
};
const issueC = {
  url: issueUrl(3),
  createdAt: '2025-12-01T00:00:00Z',
  updatedAt: '2026-01-10T12:00:00Z',
};
const issueD = {
  url: issueUrl(4),
  createdAt: '2026-02-01T00:00:00Z',
  updatedAt: '2026-02-01T00:00:00Z',
};
const issueE = {
  url: issueUrl(5),
  createdAt: '2026-01-09T08:00:00Z',
  updatedAt: '2026-01-09T10:00:00Z',
};

const cases: {
  name: string;
  issues: { url: string; createdAt: string; updatedAt: string }[];
  since: string;
  expected: string[];
}[] = [
  {
    name: 'issue created before the since midnight with no later update is excluded',
    issues: [issueA],
    since: '2026-01-10',
    expected: [],
  },
  {
    name: 'issue created exactly at the since midnight is included',
    issues: [issueB],
    since: '2026-01-10',
    expected: [issueUrl(2)],
  },
  {
    name: 'issue created long before but updated on or after since is included',
    issues: [issueC],
    since: '2026-01-10',
    expected: [issueUrl(3)],
  },
  {
    name: 'issue with both dates before since is excluded even with a same-day update',
    issues: [issueE],
    since: '2026-01-10',
    expected: [],
  },
  {
    name: 'urls are returned in input order with the qualifying issues only',
    issues: [issueA, issueB, issueC, issueD, issueE],
    since: '2026-01-10',
    expected: [issueUrl(2), issueUrl(3), issueUrl(4)],
  },
  {
    name: 'a later since excludes issues whose latest date is earlier than it',
    issues: [issueA, issueB, issueC, issueD],
    since: '2026-01-11',
    expected: [issueUrl(4)],
  },
  {
    name: 'a since after every date yields nothing',
    issues: [issueA, issueB, issueC, issueD],
    since: '2026-02-02',
    expected: [],
  },
  {
    name: 'reversed input keeps the reversed order',
    issues: [issueD, issueC, issueB],
    since: '2026-01-10',
    expected: [issueUrl(4), issueUrl(3), issueUrl(2)],
  },
  {
    name: 'empty issue list yields nothing',
    issues: [],
    since: '2026-01-10',
    expected: [],
  },
];

describe('selectBackfillIssueUrls', () => {
  test('returns urls whose createdAt or updatedAt is on or after the since date in UTC, in input order', () => {
    for (const testCase of cases) {
      const result = selectBackfillIssueUrls({
        issues: testCase.issues,
        since: testCase.since,
      });
      expect({ case: testCase.name, result }).toEqual({
        case: testCase.name,
        result: testCase.expected,
      });
    }
  });
});
