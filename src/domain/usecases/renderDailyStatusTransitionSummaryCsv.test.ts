import type { DailyStatusTransitionSummary } from './aggregateStatusTransitionsByDay';
import { renderDailyStatusTransitionSummaryCsv } from './renderDailyStatusTransitionSummaryCsv';

const header =
  'day,preparationEntryCount,reEntryCount,preparationIntervalMedianMinutes,firstPreparationToHandoffMedianMinutes';

const cases: {
  name: string;
  summaries: DailyStatusTransitionSummary[];
  expected: string;
}[] = [
  {
    name: 'no summaries renders the header line only',
    summaries: [],
    expected: `${header}\n`,
  },
  {
    name: 'all medians present render as numbers',
    summaries: [
      {
        day: '2026-01-05',
        preparationEntryCount: 3,
        reEntryCount: 2,
        preparationIntervalMedianMinutes: 30,
        firstPreparationToHandoffMedianMinutes: 20,
      },
    ],
    expected: `${header}\n2026-01-05,3,2,30,20\n`,
  },
  {
    name: 'fractional median renders with its decimal part',
    summaries: [
      {
        day: '2026-01-09',
        preparationEntryCount: 1,
        reEntryCount: 0,
        preparationIntervalMedianMinutes: 1.5,
        firstPreparationToHandoffMedianMinutes: 60,
      },
    ],
    expected: `${header}\n2026-01-09,1,0,1.5,60\n`,
  },
  {
    name: 'null hand-off median renders as an empty last cell',
    summaries: [
      {
        day: '2026-01-06',
        preparationEntryCount: 1,
        reEntryCount: 1,
        preparationIntervalMedianMinutes: 30,
        firstPreparationToHandoffMedianMinutes: null,
      },
    ],
    expected: `${header}\n2026-01-06,1,1,30,\n`,
  },
  {
    name: 'both null medians render as two empty cells',
    summaries: [
      {
        day: '2026-01-07',
        preparationEntryCount: 1,
        reEntryCount: 0,
        preparationIntervalMedianMinutes: null,
        firstPreparationToHandoffMedianMinutes: null,
      },
    ],
    expected: `${header}\n2026-01-07,1,0,,\n`,
  },
  {
    name: 'several days render one line each in the given order',
    summaries: [
      {
        day: '2026-01-05',
        preparationEntryCount: 1,
        reEntryCount: 0,
        preparationIntervalMedianMinutes: 60,
        firstPreparationToHandoffMedianMinutes: 60,
      },
      {
        day: '2026-01-06',
        preparationEntryCount: 1,
        reEntryCount: 1,
        preparationIntervalMedianMinutes: 30,
        firstPreparationToHandoffMedianMinutes: null,
      },
      {
        day: '2026-01-07',
        preparationEntryCount: 1,
        reEntryCount: 0,
        preparationIntervalMedianMinutes: null,
        firstPreparationToHandoffMedianMinutes: null,
      },
    ],
    expected: `${header}\n2026-01-05,1,0,60,60\n2026-01-06,1,1,30,\n2026-01-07,1,0,,\n`,
  },
];

describe('renderDailyStatusTransitionSummaryCsv', () => {
  test('renders the header and one comma-separated line per summary, with empty cells for null medians and a trailing newline', () => {
    for (const testCase of cases) {
      const result = renderDailyStatusTransitionSummaryCsv(testCase.summaries);
      expect({ case: testCase.name, result }).toEqual({
        case: testCase.name,
        result: testCase.expected,
      });
    }
  });
});
