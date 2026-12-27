import type { StatusTransitionRecord } from '../entities/StatusTransition';
import {
  aggregateStatusTransitionsByDay,
  type DailyStatusTransitionSummary,
} from './aggregateStatusTransitionsByDay';

const issueUrl = (issueNumber: number): string =>
  `https://github.com/example-owner/example-repo/issues/${issueNumber}`;

const transition = (
  issueNumber: number,
  fromStatus: string,
  toStatus: string,
  transitionedAt: string,
): StatusTransitionRecord => ({
  issueUrl: issueUrl(issueNumber),
  fromStatus,
  toStatus,
  transitionedAt,
});

const at = (baseIso: string, minutes: number): string =>
  new Date(Date.parse(baseIso) + minutes * 60_000)
    .toISOString()
    .replace('.000Z', 'Z');

const daily = (
  day: string,
  preparationEntryCount: number,
  reEntryCount: number,
  preparationIntervalMedianMinutes: number | null,
  firstPreparationToHandoffMedianMinutes: number | null,
): DailyStatusTransitionSummary => ({
  day,
  preparationEntryCount,
  reEntryCount,
  preparationIntervalMedianMinutes,
  firstPreparationToHandoffMedianMinutes,
});

const runCases = (
  cases: {
    name: string;
    records: StatusTransitionRecord[];
    expected: DailyStatusTransitionSummary[];
  }[],
): void => {
  for (const testCase of cases) {
    const result = aggregateStatusTransitionsByDay(testCase.records);
    expect({ case: testCase.name, result }).toEqual({
      case: testCase.name,
      result: testCase.expected,
    });
  }
};

describe('aggregateStatusTransitionsByDay', () => {
  test('counts Preparation entries and re-entries on the UTC day of each entry', () => {
    runCases([
      {
        name: 'single entry followed by a hand-off',
        records: [
          transition(
            1,
            'Awaiting Owner',
            'Preparation',
            '2026-01-05T10:00:00Z',
          ),
          transition(
            1,
            'Preparation',
            'Awaiting Owner',
            '2026-01-05T11:00:00Z',
          ),
        ],
        expected: [daily('2026-01-05', 1, 0, 60, 60)],
      },
      {
        name: 're-entry on a later day is counted on that later day',
        records: [
          transition(
            1,
            'Awaiting Owner',
            'Preparation',
            '2026-01-05T10:00:00Z',
          ),
          transition(
            1,
            'Preparation',
            'Awaiting Owner',
            '2026-01-05T11:00:00Z',
          ),
          transition(
            1,
            'Awaiting Owner',
            'Preparation',
            '2026-01-06T09:00:00Z',
          ),
          transition(1, 'Preparation', 'Done', '2026-01-06T09:30:00Z'),
        ],
        expected: [
          daily('2026-01-05', 1, 0, 60, 60),
          daily('2026-01-06', 1, 1, 30, null),
        ],
      },
      {
        name: 'several entries of one issue on one day count every re-entry',
        records: [
          transition(
            1,
            'Awaiting Owner',
            'Preparation',
            '2026-01-05T01:00:00Z',
          ),
          transition(
            1,
            'Preparation',
            'Awaiting Owner',
            '2026-01-05T01:20:00Z',
          ),
          transition(
            1,
            'Awaiting Owner',
            'Preparation',
            '2026-01-05T02:00:00Z',
          ),
          transition(1, 'Preparation', 'Done', '2026-01-05T02:40:00Z'),
          transition(1, 'Done', 'Preparation', '2026-01-05T03:00:00Z'),
        ],
        expected: [daily('2026-01-05', 3, 2, 30, 20)],
      },
      {
        name: 'entries of two issues on one day are not re-entries of each other',
        records: [
          transition(
            1,
            'Awaiting Owner',
            'Preparation',
            '2026-01-05T01:00:00Z',
          ),
          transition(
            2,
            'Awaiting Owner',
            'Preparation',
            '2026-01-05T01:05:00Z',
          ),
        ],
        expected: [daily('2026-01-05', 2, 0, null, null)],
      },
    ]);
  });

  test('computes the Preparation interval median in minutes per entry day', () => {
    runCases([
      {
        name: 'fractional interval of 90 seconds gives 1.5 minutes',
        records: [
          transition(
            1,
            'Awaiting Owner',
            'Preparation',
            '2026-01-09T00:00:00Z',
          ),
          transition(
            1,
            'Preparation',
            'Awaiting Workspace',
            '2026-01-09T00:01:30Z',
          ),
        ],
        expected: [daily('2026-01-09', 1, 0, 1.5, null)],
      },
      {
        name: 'even number of intervals averages the two middle values',
        records: [1, 2, 3, 4].flatMap((issueNumber) => [
          transition(
            issueNumber,
            'Awaiting Owner',
            'Preparation',
            '2026-01-08T00:00:00Z',
          ),
          transition(
            issueNumber,
            'Preparation',
            'Awaiting Workspace',
            at('2026-01-08T00:00:00Z', issueNumber * 10),
          ),
        ]),
        expected: [daily('2026-01-08', 4, 0, 25, null)],
      },
      {
        name: 'odd number of intervals takes the middle value',
        records: [
          [1, 5],
          [2, 50],
          [3, 15],
        ].flatMap(([issueNumber, minutes]) => [
          transition(
            issueNumber,
            'Awaiting Owner',
            'Preparation',
            '2026-01-10T00:00:00Z',
          ),
          transition(
            issueNumber,
            'Preparation',
            'Awaiting Workspace',
            at('2026-01-10T00:00:00Z', minutes),
          ),
        ]),
        expected: [daily('2026-01-10', 3, 0, 15, null)],
      },
      {
        name: 'interval of each entry ends at the first transition leaving Preparation after it',
        records: [
          transition(
            1,
            'Awaiting Owner',
            'Preparation',
            '2026-01-11T00:00:00Z',
          ),
          transition(
            1,
            'Preparation',
            'Awaiting Workspace',
            '2026-01-11T00:10:00Z',
          ),
          transition(
            1,
            'Awaiting Workspace',
            'Preparation',
            '2026-01-11T00:20:00Z',
          ),
          transition(1, 'Preparation', 'Done', '2026-01-11T00:50:00Z'),
        ],
        expected: [daily('2026-01-11', 2, 1, 20, 50)],
      },
      {
        name: 'entry with no leaving transition is excluded from the interval median',
        records: [
          transition(
            1,
            'Awaiting Owner',
            'Preparation',
            '2026-01-12T00:00:00Z',
          ),
          transition(
            1,
            'Preparation',
            'Awaiting Workspace',
            '2026-01-12T00:05:00Z',
          ),
          transition(
            2,
            'Awaiting Owner',
            'Preparation',
            '2026-01-12T00:00:00Z',
          ),
        ],
        expected: [daily('2026-01-12', 2, 0, 5, null)],
      },
      {
        name: 'entries with no leaving transition at all give null interval and hand-off medians',
        records: [
          transition(
            1,
            'Awaiting Owner',
            'Preparation',
            '2026-01-07T00:00:00Z',
          ),
        ],
        expected: [daily('2026-01-07', 1, 0, null, null)],
      },
    ]);
  });

  test('computes the first-Preparation-to-hand-off median per day of the first entry', () => {
    runCases([
      {
        name: 'hand-off to Awaiting Owner, Awaiting Quality Check or Done each count',
        records: [
          transition(
            1,
            'Awaiting Owner',
            'Preparation',
            '2026-01-13T00:00:00Z',
          ),
          transition(
            1,
            'Preparation',
            'Awaiting Workspace',
            '2026-01-13T00:05:00Z',
          ),
          transition(
            1,
            'Awaiting Workspace',
            'Awaiting Owner',
            '2026-01-13T00:30:00Z',
          ),
          transition(
            2,
            'Awaiting Owner',
            'Preparation',
            '2026-01-13T00:00:00Z',
          ),
          transition(
            2,
            'Preparation',
            'Awaiting Workspace',
            '2026-01-13T00:05:00Z',
          ),
          transition(
            2,
            'Awaiting Workspace',
            'Awaiting Quality Check',
            '2026-01-13T00:50:00Z',
          ),
          transition(
            3,
            'Awaiting Owner',
            'Preparation',
            '2026-01-13T00:00:00Z',
          ),
          transition(
            3,
            'Preparation',
            'Awaiting Workspace',
            '2026-01-13T00:05:00Z',
          ),
          transition(3, 'Awaiting Workspace', 'Done', '2026-01-13T01:10:00Z'),
        ],
        expected: [daily('2026-01-13', 3, 0, 5, 50)],
      },
      {
        name: 'a status outside the hand-off set does not end the measurement',
        records: [
          transition(
            1,
            'Awaiting Owner',
            'Preparation',
            '2026-01-14T00:00:00Z',
          ),
          transition(1, 'Preparation', 'Review', '2026-01-14T00:10:00Z'),
          transition(1, 'Review', 'Done', '2026-01-14T00:40:00Z'),
          transition(
            2,
            'Awaiting Owner',
            'Preparation',
            '2026-01-14T00:00:00Z',
          ),
          transition(2, 'Preparation', 'Review', '2026-01-14T00:10:00Z'),
        ],
        expected: [daily('2026-01-14', 2, 0, 10, 40)],
      },
      {
        name: 'hand-off before the first entry is ignored',
        records: [
          transition(
            1,
            'Preparation',
            'Awaiting Owner',
            '2026-01-15T00:00:00Z',
          ),
          transition(
            1,
            'Awaiting Owner',
            'Preparation',
            '2026-01-15T00:10:00Z',
          ),
          transition(
            1,
            'Preparation',
            'Awaiting Workspace',
            '2026-01-15T00:20:00Z',
          ),
          transition(1, 'Awaiting Workspace', 'Done', '2026-01-15T00:50:00Z'),
        ],
        expected: [daily('2026-01-15', 1, 0, 10, 40)],
      },
    ]);
  });

  test('orders records by transitionedAt and days by ascending date', () => {
    runCases([
      {
        name: 'entry day is the UTC day of transitionedAt across midnight',
        records: [
          transition(
            1,
            'Awaiting Owner',
            'Preparation',
            '2026-01-15T23:59:00Z',
          ),
          transition(
            1,
            'Preparation',
            'Awaiting Owner',
            '2026-01-16T00:01:00Z',
          ),
          transition(
            2,
            'Awaiting Owner',
            'Preparation',
            '2026-01-16T00:00:00Z',
          ),
        ],
        expected: [
          daily('2026-01-15', 1, 0, 2, 2),
          daily('2026-01-16', 1, 0, null, null),
        ],
      },
      {
        name: 'days are returned ascending when the input lists the later day first',
        records: [
          transition(
            2,
            'Awaiting Owner',
            'Preparation',
            '2026-01-16T00:00:00Z',
          ),
          transition(
            1,
            'Preparation',
            'Awaiting Owner',
            '2026-01-16T00:01:00Z',
          ),
          transition(
            1,
            'Awaiting Owner',
            'Preparation',
            '2026-01-15T23:59:00Z',
          ),
        ],
        expected: [
          daily('2026-01-15', 1, 0, 2, 2),
          daily('2026-01-16', 1, 0, null, null),
        ],
      },
      {
        name: 'unordered records of one issue are ordered by transitionedAt before pairing',
        records: [
          transition(
            1,
            'Awaiting Owner',
            'Preparation',
            '2026-01-06T09:00:00Z',
          ),
          transition(1, 'Preparation', 'Done', '2026-01-06T09:30:00Z'),
          transition(
            1,
            'Preparation',
            'Awaiting Owner',
            '2026-01-05T11:00:00Z',
          ),
          transition(
            1,
            'Awaiting Owner',
            'Preparation',
            '2026-01-05T10:00:00Z',
          ),
        ],
        expected: [
          daily('2026-01-05', 1, 0, 60, 60),
          daily('2026-01-06', 1, 1, 30, null),
        ],
      },
      {
        name: 'empty input yields no days',
        records: [],
        expected: [],
      },
    ]);
  });
});
