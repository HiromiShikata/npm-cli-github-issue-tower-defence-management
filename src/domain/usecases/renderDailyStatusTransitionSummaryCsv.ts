import type { DailyStatusTransitionSummary } from './aggregateStatusTransitionsByDay';

const CSV_HEADER =
  'day,preparationEntryCount,reEntryCount,preparationIntervalMedianMinutes,firstPreparationToHandoffMedianMinutes';

const medianCellOf = (value: number | null): string =>
  value === null ? '' : String(value);

export const renderDailyStatusTransitionSummaryCsv = (
  summaries: DailyStatusTransitionSummary[],
): string => {
  const lines = summaries.map((summary) =>
    [
      summary.day,
      String(summary.preparationEntryCount),
      String(summary.reEntryCount),
      medianCellOf(summary.preparationIntervalMedianMinutes),
      medianCellOf(summary.firstPreparationToHandoffMedianMinutes),
    ].join(','),
  );
  return `${[CSV_HEADER, ...lines].join('\n')}\n`;
};
