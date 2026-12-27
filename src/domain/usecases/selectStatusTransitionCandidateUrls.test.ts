import type { IssueStatusEntry } from './adapter-interfaces/StatusTransitionSyncStateRepository';
import type { IssueStatusSnapshot } from './issueStatusSnapshotOf';
import { selectStatusTransitionCandidateUrls } from './selectStatusTransitionCandidateUrls';

const issueUrlOf = (issueNumber: number): string =>
  `https://github.com/example-org/example-repo/issues/${issueNumber}`;

type Case = {
  name: string;
  issues: IssueStatusSnapshot[];
  statusByIssueUrl: Record<string, IssueStatusEntry>;
  expected: string[];
};

const cases: Case[] = [
  {
    name: 'changed issues come first and stored URLs absent from issues follow',
    issues: [
      {
        issueUrl: issueUrlOf(1),
        status: 'Preparation',
        statusEnteredAt: '2026-01-05T10:00:00Z',
      },
      {
        issueUrl: issueUrlOf(2),
        status: 'Awaiting Owner',
        statusEnteredAt: null,
      },
    ],
    statusByIssueUrl: {
      [issueUrlOf(1)]: {
        status: 'Awaiting Owner',
        statusEnteredAt: '2026-01-04T10:00:00Z',
      },
      [issueUrlOf(2)]: { status: 'Awaiting Owner', statusEnteredAt: null },
      [issueUrlOf(3)]: { status: 'Done', statusEnteredAt: null },
      [issueUrlOf(4)]: { status: 'Done', statusEnteredAt: null },
    },
    expected: [issueUrlOf(1), issueUrlOf(3), issueUrlOf(4)],
  },
  {
    name: 'duplicate stored and changed URLs are returned once in first-seen order',
    issues: [
      {
        issueUrl: issueUrlOf(3),
        status: 'Preparation',
        statusEnteredAt: null,
      },
      {
        issueUrl: issueUrlOf(3),
        status: 'Preparation',
        statusEnteredAt: null,
      },
    ],
    statusByIssueUrl: {
      [issueUrlOf(3)]: { status: 'Awaiting Owner', statusEnteredAt: null },
      [issueUrlOf(5)]: { status: 'Done', statusEnteredAt: null },
    },
    expected: [issueUrlOf(3), issueUrlOf(5)],
  },
];

describe('selectStatusTransitionCandidateUrls', () => {
  test('returns changed issues followed by stored URLs absent from issues without duplicates', () => {
    for (const testCase of cases) {
      expect({
        case: testCase.name,
        result: selectStatusTransitionCandidateUrls({
          issues: testCase.issues,
          statusByIssueUrl: testCase.statusByIssueUrl,
        }),
      }).toEqual({ case: testCase.name, result: testCase.expected });
    }
  });
});
