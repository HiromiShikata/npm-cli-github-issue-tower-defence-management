import type { StatusTransitionRecord } from '../entities/StatusTransition';
import { selectNewStatusTransitions } from './selectNewStatusTransitions';

const issueUrlA = 'https://github.com/example-owner/example-repo/issues/1';
const issueUrlB = 'https://github.com/example-owner/example-repo/issues/2';

const transition = (
  issueUrl: string,
  fromStatus: string,
  toStatus: string,
  transitionedAt: string,
): StatusTransitionRecord => ({
  issueUrl,
  fromStatus,
  toStatus,
  transitionedAt,
});

const recordA1 = transition(
  issueUrlA,
  'Awaiting Owner',
  'Preparation',
  '2026-01-05T10:00:00Z',
);
const recordA2 = transition(
  issueUrlA,
  'Preparation',
  'Awaiting Owner',
  '2026-01-05T11:00:00Z',
);
const recordB1 = transition(
  issueUrlB,
  'Awaiting Owner',
  'Preparation',
  '2026-01-05T10:00:00Z',
);

const cases: {
  name: string;
  existing: StatusTransitionRecord[];
  fetched: StatusTransitionRecord[];
  expected: StatusTransitionRecord[];
}[] = [
  {
    name: 'no existing records keeps every fetched record in fetched order',
    existing: [],
    fetched: [recordA2, recordA1, recordB1],
    expected: [recordA2, recordA1, recordB1],
  },
  {
    name: 'fetched records identical to existing ones are dropped',
    existing: [recordA1, recordB1],
    fetched: [recordA1, recordA2, recordB1],
    expected: [recordA2],
  },
  {
    name: 'all fetched records already present yields nothing',
    existing: [recordA1, recordA2],
    fetched: [recordA2, recordA1],
    expected: [],
  },
  {
    name: 'same status pair at a different transitionedAt is a new record',
    existing: [recordA1],
    fetched: [
      transition(
        issueUrlA,
        'Awaiting Owner',
        'Preparation',
        '2026-01-05T10:00:01Z',
      ),
    ],
    expected: [
      transition(
        issueUrlA,
        'Awaiting Owner',
        'Preparation',
        '2026-01-05T10:00:01Z',
      ),
    ],
  },
  {
    name: 'same transitionedAt and toStatus with a different fromStatus is a new record',
    existing: [recordA1],
    fetched: [
      transition(issueUrlA, 'Done', 'Preparation', '2026-01-05T10:00:00Z'),
    ],
    expected: [
      transition(issueUrlA, 'Done', 'Preparation', '2026-01-05T10:00:00Z'),
    ],
  },
  {
    name: 'same transitionedAt and fromStatus with a different toStatus is a new record',
    existing: [recordA1],
    fetched: [
      transition(
        issueUrlA,
        'Awaiting Owner',
        'Awaiting Workspace',
        '2026-01-05T10:00:00Z',
      ),
    ],
    expected: [
      transition(
        issueUrlA,
        'Awaiting Owner',
        'Awaiting Workspace',
        '2026-01-05T10:00:00Z',
      ),
    ],
  },
  {
    name: 'same fields on a different issue is a new record',
    existing: [recordA1],
    fetched: [
      transition(
        issueUrlB,
        'Awaiting Owner',
        'Preparation',
        '2026-01-05T10:00:00Z',
      ),
    ],
    expected: [
      transition(
        issueUrlB,
        'Awaiting Owner',
        'Preparation',
        '2026-01-05T10:00:00Z',
      ),
    ],
  },
  {
    name: 'identical records repeated within fetched are kept once at first position',
    existing: [],
    fetched: [recordA1, recordA2, recordA1, recordB1, recordA2],
    expected: [recordA1, recordA2, recordB1],
  },
  {
    name: 'empty fetched yields nothing',
    existing: [recordA1],
    fetched: [],
    expected: [],
  },
];

describe('selectNewStatusTransitions', () => {
  test('returns the fetched records that are not already present, deduplicated, in fetched order', () => {
    for (const testCase of cases) {
      const result = selectNewStatusTransitions({
        existing: testCase.existing,
        fetched: testCase.fetched,
      });
      expect({ case: testCase.name, result }).toEqual({
        case: testCase.name,
        result: testCase.expected,
      });
    }
  });
});
